const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const MAX_REQUEST_SIZE_BYTES = Math.ceil((MAX_FILE_SIZE_BYTES * 4) / 3) + 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'svg',
  'txt',
  'cs',
  'cpp',
  'c',
  'h',
  'hpp',
  'md',
  'json',
  'xml',
  'csv',
  'log',
]);
const storageDirectory = path.resolve(
  process.env.SHARE_STORAGE_DIR || path.join(__dirname, '..', '.data', 'shares')
);
const distributionDirectory = path.resolve(__dirname, '..', 'dist');
const apiOnly = process.argv.includes('--api-only');
const port = Number(process.env.PORT || (apiOnly ? 3001 : 3000));

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

async function readRequestBody(request) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_REQUEST_SIZE_BYTES) {
      const error = new Error('The upload exceeds the 25 MB file limit.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isValidBase64(value) {
  if (value.length % 4 !== 0) return false;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return false;
  }
  return Buffer.from(value, 'base64').toString('base64') === value;
}

async function createShare(request, response) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    sendJson(response, 415, { error: 'Expected a JSON upload.' });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(await readRequestBody(request));
  } catch (error) {
    sendJson(response, error.statusCode || 400, {
      error: error.statusCode ? error.message : 'Invalid JSON upload.',
    });
    return;
  }

  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  const extension = path.extname(name).slice(1).toLowerCase();
  const contentBase64 =
    typeof payload.contentBase64 === 'string' ? payload.contentBase64 : null;

  if (
    !name ||
    name.length > 255 ||
    /[\\/\u0000-\u001f]/.test(name) ||
    !ALLOWED_EXTENSIONS.has(extension) ||
    contentBase64 === null ||
    !isValidBase64(contentBase64)
  ) {
    sendJson(response, 400, { error: 'Invalid file name, format, or file content.' });
    return;
  }

  const content = Buffer.from(contentBase64, 'base64');
  if (content.byteLength > MAX_FILE_SIZE_BYTES) {
    sendJson(response, 413, { error: 'Files larger than 25 MB cannot be shared.' });
    return;
  }

  const token = randomBytes(32).toString('hex');
  const metadata = {
    name,
    extension,
    mimeType:
      typeof payload.mimeType === 'string' && payload.mimeType.length <= 200
        ? payload.mimeType
        : 'application/octet-stream',
    sizeBytes: content.byteLength,
    uploadedAt: Date.now(),
  };
  const contentPath = path.join(storageDirectory, `${token}.bin`);
  const metadataPath = path.join(storageDirectory, `${token}.json`);

  try {
    await fs.mkdir(storageDirectory, { recursive: true });
    await fs.writeFile(contentPath, content, { flag: 'wx' });
    try {
      await fs.writeFile(metadataPath, JSON.stringify(metadata), { flag: 'wx' });
    } catch (error) {
      await fs.unlink(contentPath).catch(() => {});
      throw error;
    }
  } catch (error) {
    console.error('Unable to persist shared file:', error);
    sendJson(response, 500, { error: 'The file could not be stored on the server.' });
    return;
  }

  sendJson(response, 201, { token });
}

async function getShare(token, response) {
  if (!/^[a-f0-9]{64}$/.test(token)) {
    sendJson(response, 404, { error: 'This share link is invalid or unavailable.' });
    return;
  }

  try {
    const [metadataText, content] = await Promise.all([
      fs.readFile(path.join(storageDirectory, `${token}.json`), 'utf8'),
      fs.readFile(path.join(storageDirectory, `${token}.bin`)),
    ]);
    const metadata = JSON.parse(metadataText);
    sendJson(response, 200, {
      ...metadata,
      contentBase64: content.toString('base64'),
    });
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'This share link is invalid or unavailable.' });
      return;
    }
    console.error('Unable to read shared file:', error);
    sendJson(response, 500, { error: 'The shared file could not be read.' });
  }
}

async function serveStaticFile(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 404, { error: 'Not found.' });
    return;
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(response, 400, { error: 'Invalid request path.' });
    return;
  }

  const candidate = path.resolve(distributionDirectory, `.${decodedPath}`);
  const isInsideDistribution = candidate.startsWith(`${distributionDirectory}${path.sep}`);
  let filePath = isInsideDistribution ? candidate : path.join(distributionDirectory, 'index.html');
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) filePath = path.join(distributionDirectory, 'index.html');
  } catch {
    filePath = path.join(distributionDirectory, 'index.html');
  }

  try {
    const content = await fs.readFile(filePath);
    const contentTypes = {
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.ico': 'image/x-icon',
      '.js': 'text/javascript; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.png': 'image/png',
      '.svg': 'image/svg+xml',
      '.webp': 'image/webp',
    };
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
      'Content-Length': content.length,
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendJson(response, 404, { error: 'Build output not found. Run npm run build first.' });
      return;
    }
    console.error('Unable to serve built application:', error);
    sendJson(response, 500, { error: 'The application could not be served.' });
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/api/health') {
    sendJson(response, 200, { status: 'ok' });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/shares') {
    await createShare(request, response);
    return;
  }
  const shareMatch = url.pathname.match(/^\/api\/shares\/([^/]+)$/);
  if (request.method === 'GET' && shareMatch) {
    await getShare(shareMatch[1], response);
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    sendJson(response, 404, { error: 'Not found.' });
    return;
  }
  if (apiOnly) {
    sendJson(response, 404, { error: 'Not found.' });
    return;
  }
  await serveStaticFile(request, response, url.pathname);
});

server.listen(port, '0.0.0.0', () => {
  console.log(`SecureWebview server listening on http://0.0.0.0:${port}`);
});
