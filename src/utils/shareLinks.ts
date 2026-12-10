import { ProtectedFileItem } from '../types/files';

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // Use the status-based message below when the API response is not JSON.
  }
  return `Request failed (${response.status}).`;
}

export async function createShareLink(file: ProtectedFileItem): Promise<string> {
  const bytes = file.buffer
    ? new Uint8Array(file.buffer)
    : new TextEncoder().encode(file.textContent ?? '');

  if (bytes.byteLength > MAX_FILE_SIZE_BYTES) {
    throw new Error('Files larger than 25 MB cannot be shared.');
  }

  const response = await fetch('/api/shares', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: file.name,
      mimeType: file.mimeType,
      contentBase64: encodeBase64(bytes),
    }),
  });

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const result = (await response.json()) as { token?: string };
  if (!result.token || !/^[a-f0-9]{64}$/.test(result.token)) {
    throw new Error('The server returned an invalid share token.');
  }

  const shareUrl = new URL(window.location.href);
  shareUrl.search = '';
  shareUrl.hash = `#/share/${result.token}`;
  return shareUrl.toString();
}

export async function loadSharedFile(token: string): Promise<ProtectedFileItem> {
  const response = await fetch(`/api/shares/${encodeURIComponent(token)}`, {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const shared = (await response.json()) as {
    name: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAt: number;
    contentBase64: string;
  };
  const extension = shared.name.split('.').pop()?.toLowerCase() ?? '';
  const imageExtensions = new Set([
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'bmp',
    'svg',
    'avif',
  ]);
  const category = extension === 'pdf' ? 'pdf' : imageExtensions.has(extension) ? 'image' : 'code';
  const buffer = decodeBase64(shared.contentBase64);
  const file: ProtectedFileItem = {
    id: `shared-${token}`,
    name: shared.name,
    extension,
    category,
    sizeBytes: shared.sizeBytes,
    uploadedAt: shared.uploadedAt,
    mimeType: shared.mimeType,
  };

  if (category === 'code') {
    const textContent = new TextDecoder().decode(buffer);
    file.textContent = textContent;
    file.lineCount = textContent.split(/\r\n|\r|\n/).length;
  } else {
    file.buffer = buffer;
  }
  return file;
}
