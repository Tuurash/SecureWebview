import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { withInternalCanvasRender } from '../security/protectionEngine';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export function drawWatermarkPattern(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sessionStamp: string,
  subtle = true
): void {
  ctx.save();
  ctx.fillStyle = subtle ? 'rgba(100, 116, 139, 0.13)' : 'rgba(100, 116, 139, 0.18)';
  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';

  const label = `PROTECTED · ${sessionStamp} · NO COPY`;
  const stepX = 270;
  const stepY = 140;

  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 6);
  ctx.translate(-width / 2, -height / 2);

  for (let y = -height; y < height * 2; y += stepY) {
    for (let x = -width; x < width * 2; x += stepX) {
      ctx.fillText(label, x, y);
    }
  }
  ctx.restore();
}

export async function getPdfPageCount(buffer: ArrayBuffer): Promise<number> {
  const copy = buffer.slice(0);
  const loadingTask = pdfjsLib.getDocument({ data: copy });
  const pdf = await loadingTask.promise;
  const numPages = pdf.numPages;
  await pdf.destroy();
  return numPages;
}

export async function renderPdfPageToCanvas(
  buffer: ArrayBuffer,
  canvas: HTMLCanvasElement,
  pageNumber: number,
  targetWidth: number,
  sessionStamp: string,
  isThumbnail = false
): Promise<{ width: number; height: number; totalPages: number }> {
  const copy = buffer.slice(0);
  const loadingTask = pdfjsLib.getDocument({ data: copy });
  const pdf = await loadingTask.promise;

  try {
    const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
    const page = await pdf.getPage(safePage);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = targetWidth / unscaledViewport.width;
    const viewport = page.getViewport({ scale: scale * dpr });

    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { width: 0, height: 0, totalPages: pdf.numPages };
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await withInternalCanvasRender(canvas, async () => {
      await page.render({
        canvasContext: ctx,
        viewport,
      }).promise;
    });

    ctx.save();
    ctx.scale(dpr, dpr);
    drawWatermarkPattern(
      ctx,
      viewport.width / dpr,
      viewport.height / dpr,
      sessionStamp,
      isThumbnail
    );
    ctx.restore();

    return {
      width: Math.floor(viewport.width / dpr),
      height: Math.floor(viewport.height / dpr),
      totalPages: pdf.numPages,
    };
  } finally {
    await pdf.destroy();
  }
}

export async function renderPdfDocumentToCanvases(
  buffer: ArrayBuffer,
  canvases: HTMLCanvasElement[],
  targetWidth: number,
  sessionStamp: string,
  signal: AbortSignal
): Promise<number> {
  const loadingTask = pdfjsLib.getDocument({ data: buffer.slice(0) });
  let cancelRender: (() => void) | null = null;
  const cancelCurrentRender = () => cancelRender?.();
  signal.addEventListener('abort', cancelCurrentRender);

  try {
    const pdf = await loadingTask.promise;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      if (signal.aborted) break;
      const canvas = canvases[pageNumber - 1];
      if (!canvas) continue;

      const page = await pdf.getPage(pageNumber);
      if (signal.aborted) break;
      const unscaledViewport = page.getViewport({ scale: 1 });
      const scale = (targetWidth / unscaledViewport.width) * dpr;
      const viewport = page.getViewport({ scale });

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
      canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error(`Unable to render PDF page ${pageNumber}.`);
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const renderTask = page.render({ canvasContext: ctx, viewport });
      cancelRender = () => renderTask.cancel();

      try {
        await withInternalCanvasRender(canvas, () => renderTask.promise);
      } catch (error) {
        if (signal.aborted) break;
        throw error;
      } finally {
        cancelRender = null;
      }

      if (signal.aborted) break;
      ctx.save();
      ctx.scale(dpr, dpr);
      drawWatermarkPattern(
        ctx,
        viewport.width / dpr,
        viewport.height / dpr,
        sessionStamp
      );
      ctx.restore();
    }

    return pdf.numPages;
  } finally {
    signal.removeEventListener('abort', cancelCurrentRender);
    await loadingTask.destroy();
  }
}

export async function renderImageBufferToCanvas(
  buffer: ArrayBuffer,
  mimeType: string,
  canvas: HTMLCanvasElement,
  maxWidth: number,
  maxHeight: number,
  sessionStamp: string,
  isThumbnail = false
): Promise<{ naturalWidth: number; naturalHeight: number }> {
  const blob = new Blob([buffer], { type: mimeType || 'image/png' });
  const objectUrl = URL.createObjectURL(blob);

  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to decode image buffer.'));
      img.src = objectUrl;
    });

    const natW = img.naturalWidth || 800;
    const natH = img.naturalHeight || 600;
    const ratio = Math.min(maxWidth / natW, maxHeight / natH, isThumbnail ? 1 : 2);
    const cssW = Math.max(1, Math.floor(natW * ratio));
    const cssH = Math.max(1, Math.floor(natH * ratio));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.drawImage(img, 0, 0, cssW, cssH);
      drawWatermarkPattern(ctx, cssW, cssH, sessionStamp, isThumbnail);
    }

    return { naturalWidth: natW, naturalHeight: natH };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface SyntaxToken {
  text: string;
  color: string;
}

const C_LIKE_KEYWORDS = new Set([
  'using',
  'namespace',
  'public',
  'private',
  'protected',
  'internal',
  'sealed',
  'static',
  'readonly',
  'class',
  'struct',
  'enum',
  'interface',
  'void',
  'bool',
  'int',
  'float',
  'double',
  'char',
  'string',
  'var',
  'const',
  'auto',
  'explicit',
  'virtual',
  'override',
  'return',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'continue',
  'new',
  'true',
  'false',
  'null',
  'nullptr',
  'std',
  'include',
  'define',
  'pragma',
  'template',
  'typename',
  'import',
  'export',
  'function',
  'async',
  'await',
  'try',
  'catch',
  'throw',
]);

function tokenizeLine(line: string, ext: string): SyntaxToken[] {
  const isPlainText = ext === 'txt' || ext === 'log' || ext === 'md' || ext === 'csv';
  if (isPlainText) {
    return [{ text: line, color: '#e2e8f0' }];
  }

  const trimmed = line.trimStart();
  if (trimmed.startsWith('//')) {
    return [{ text: line, color: '#64748b' }];
  }
  if (trimmed.startsWith('#')) {
    return [{ text: line, color: '#38bdf8' }];
  }

  const tokens: SyntaxToken[] = [];
  const regex = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*$|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?\b|[^\s"'\w]+|\s+)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    const val = match[0];
    if (val.startsWith('//')) {
      tokens.push({ text: val, color: '#64748b' });
    } else if (val.startsWith('"') || val.startsWith("'")) {
      tokens.push({ text: val, color: '#86efac' });
    } else if (/^\d/.test(val)) {
      tokens.push({ text: val, color: '#fbbf24' });
    } else if (C_LIKE_KEYWORDS.has(val)) {
      tokens.push({ text: val, color: '#93c5fd' });
    } else {
      tokens.push({ text: val, color: '#e2e8f0' });
    }
  }

  return tokens.length > 0 ? tokens : [{ text: line, color: '#e2e8f0' }];
}

export function renderCodeSliceToCanvas(
  lines: string[],
  startLineIndex: number,
  extension: string,
  canvas: HTMLCanvasElement,
  width: number,
  sessionStamp: string,
  options: {
    fontSize?: number;
    lineHeight?: number;
    padding?: number;
    showLineNumbers?: boolean;
    isThumbnail?: boolean;
  } = {}
): void {
  const fontSize = options.fontSize ?? 13;
  const lineHeight = options.lineHeight ?? 21;
  const padding = options.padding ?? 18;
  const showLineNumbers = options.showLineNumbers ?? true;
  const isThumbnail = options.isThumbnail ?? false;

  const totalHeight = Math.max(120, lines.length * lineHeight + padding * 2);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(totalHeight * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${totalHeight}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, totalHeight);

  const gutterWidth = showLineNumbers ? 52 : 0;
  if (showLineNumbers) {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, gutterWidth, totalHeight);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gutterWidth, 0);
    ctx.lineTo(gutterWidth, totalHeight);
    ctx.stroke();
  }

  ctx.font = `400 ${fontSize}px "JetBrains Mono", monospace`;
  ctx.textBaseline = 'top';

  const codeStartX = gutterWidth + padding;
  const maxTextWidth = width - codeStartX - padding;

  lines.forEach((rawLine, i) => {
    const y = padding + i * lineHeight;
    const lineNum = startLineIndex + i + 1;

    if (showLineNumbers) {
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'right';
      ctx.fillText(String(lineNum), gutterWidth - 12, y);
      ctx.textAlign = 'left';
    }

    const expanded = rawLine.replace(/\t/g, '    ');
    const tokens = tokenizeLine(expanded, extension);
    let cursorX = codeStartX;

    for (const token of tokens) {
      if (cursorX > codeStartX + maxTextWidth) break;
      ctx.fillStyle = token.color;
      ctx.fillText(token.text, cursorX, y);
      cursorX += ctx.measureText(token.text).width;
    }
  });

  drawWatermarkPattern(ctx, width, totalHeight, sessionStamp, isThumbnail);
}
