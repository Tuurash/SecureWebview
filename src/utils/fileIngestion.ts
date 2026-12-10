import { FileCategory, ProtectedFileItem } from '../types/files';

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'svg',
  'avif',
]);

const CODE_TEXT_EXTENSIONS = new Set([
  'txt',
  'cs',
  'cpp',
  'c',
  'cc',
  'cxx',
  'h',
  'hpp',
  'hxx',
  'md',
  'json',
  'xml',
  'csv',
  'log',
  'ini',
  'yaml',
  'yml',
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'java',
  'rs',
  'go',
]);

export const ACCEPTED_FILE_EXTENSIONS =
  '.pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,.txt,.cs,.cpp,.c,.h,.hpp,.md,.json,.xml,.csv,.log';

export function getFileExtension(filename: string): string {
  const parts = filename.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

export function classifyFile(file: File): FileCategory | null {
  const ext = getFileExtension(file.name);
  if (ext === 'pdf' || file.type === 'application/pdf') {
    return 'pdf';
  }
  if (IMAGE_EXTENSIONS.has(ext) || file.type.startsWith('image/')) {
    return 'image';
  }
  if (CODE_TEXT_EXTENSIONS.has(ext) || file.type.startsWith('text/')) {
    return 'code';
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function getFormatLabel(ext: string, category: FileCategory): string {
  const labels: Record<string, string> = {
    pdf: 'PDF Document',
    cs: 'C# Source',
    cpp: 'C++ Source',
    c: 'C Source',
    h: 'C/C++ Header',
    hpp: 'C++ Header',
    txt: 'Plain Text',
    md: 'Markdown',
    json: 'JSON Data',
    xml: 'XML Document',
    csv: 'CSV Table',
    log: 'Log File',
    png: 'PNG Image',
    jpg: 'JPEG Image',
    jpeg: 'JPEG Image',
    webp: 'WebP Image',
    gif: 'GIF Image',
    svg: 'SVG Vector',
  };
  if (labels[ext]) return labels[ext];
  if (category === 'image') return `${ext.toUpperCase()} Image`;
  if (category === 'code') return `${ext.toUpperCase()} File`;
  return 'Document';
}

export async function ingestUploadedFiles(
  fileList: FileList | File[]
): Promise<{ accepted: ProtectedFileItem[]; rejected: string[] }> {
  const accepted: ProtectedFileItem[] = [];
  const rejected: string[] = [];

  for (const file of Array.from(fileList)) {
    const category = classifyFile(file);
    if (!category) {
      rejected.push(file.name);
      continue;
    }

    const ext = getFileExtension(file.name) || (category === 'pdf' ? 'pdf' : 'txt');
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    if (category === 'code') {
      const textContent = await file.text();
      accepted.push({
        id,
        name: file.name,
        extension: ext,
        category,
        sizeBytes: file.size,
        uploadedAt: Date.now(),
        mimeType: file.type || 'text/plain',
        textContent,
        lineCount: textContent.split(/\r\n|\r|\n/).length,
      });
    } else {
      const buffer = await file.arrayBuffer();
      accepted.push({
        id,
        name: file.name,
        extension: ext,
        category,
        sizeBytes: file.size,
        uploadedAt: Date.now(),
        mimeType: file.type || (category === 'pdf' ? 'application/pdf' : 'image/png'),
        buffer,
      });
    }
  }

  return { accepted, rejected };
}

/**
 * Generates a valid single-page PDF byte buffer for sample testing without network fetches.
 */
function buildSamplePdfBuffer(): ArrayBuffer {
  const textLines = [
    'SECUREWEBVIEW CONFIDENTIAL SPECIFICATION',
    'Document ID: SWV-2026-0419',
    'Classification: Restricted Read-Only Review',
    '',
    '1. Protected Rendering Pipeline',
    'All PDF pages are rasterized directly onto an isolated HTML5 canvas.',
    'Native browser PDF viewers, download toolbars, and print dialogs are',
    'bypassed so raw PDF streams are never exposed to the user interface.',
    '',
    '2. Zero-Copy & Anti-Selection Enforcement',
    'Text layers are never mounted into the DOM. Clipboard events, drag',
    'operations, and print media rules remain locked across the session.',
    '',
    '3. Userscript & Tamper Mitigation',
    'Runtime integrity guards monitor script injections, prototype hooks,',
    'and capture shortcuts. Any detected bypass revokes session access.',
  ];

  const streamOps = [
    'BT',
    '/F1 15 Tf',
    '54 740 Td',
    `(SECUREWEBVIEW CONFIDENTIAL SPECIFICATION) Tj`,
    '0 -22 Td',
    '/F2 10 Tf',
    ...textLines.slice(1).map((line) => {
      const escaped = line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
      return `(${escaped}) Tj 0 -18 Td`;
    }),
    'ET',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamOps.length} >>\nstream\n${streamOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return new TextEncoder().encode(pdf).buffer;
}

/**
 * Generates an offscreen PNG diagram buffer for sample testing.
 */
async function buildSampleDiagramBuffer(): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 600;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new ArrayBuffer(0);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 960, 600);

  // Subtle architectural grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= 960; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 600);
    ctx.stroke();
  }
  for (let y = 0; y <= 600; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(960, y);
    ctx.stroke();
  }

  // Diagram title
  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 24px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Protected Rendering Pipeline Schematic', 60, 72);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 14px "DM Sans", sans-serif';
  ctx.fillText('In-memory buffer -> Canvas rasterization -> Watermark & DOM integrity overlay', 60, 100);

  const boxes = [
    { x: 60, y: 170, w: 230, h: 150, title: '01. File Ingestion', desc: 'Session memory by default\nPersisted only when shared' },
    { x: 365, y: 170, w: 230, h: 150, title: '02. Canvas Raster', desc: 'PDF.js / Pixel surface\nZero DOM text nodes' },
    { x: 670, y: 170, w: 230, h: 150, title: '03. Runtime Guard', desc: 'Tamper & userscript check\nInstant redirect on breach' },
  ];

  boxes.forEach((box, i) => {
    ctx.fillStyle = '#1e293b';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 16px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(box.title, box.x + 20, box.y + 42);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '400 13px "DM Sans", sans-serif';
    const lines = box.desc.split('\n');
    lines.forEach((line, idx) => {
      ctx.fillText(line, box.x + 20, box.y + 80 + idx * 22);
    });

    if (i < boxes.length - 1) {
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(box.x + box.w + 10, box.y + 75);
      ctx.lineTo(box.x + box.w + 65, box.y + 75);
      ctx.stroke();
    }
  });

  ctx.fillStyle = '#64748b';
  ctx.font = '500 12px "JetBrains Mono", monospace';
  ctx.fillText('SAMPLE ASSET // RENDERED VIA PROTECTED CANVAS', 60, 540);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!blob) return new ArrayBuffer(0);
  return blob.arrayBuffer();
}

export async function createSampleProjectFiles(): Promise<ProtectedFileItem[]> {
  const csSource = `using System;
using System.Security.Cryptography;
using System.Text;

namespace SecureWebview.Core
{
    public sealed class VaultSessionGuard
    {
        private readonly string _sessionToken;
        private bool _accessRevoked;

        public VaultSessionGuard(string operatorId)
        {
            using var sha = SHA256.Create();
            var raw = Encoding.UTF8.GetBytes($"{operatorId}:{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}");
            _sessionToken = Convert.ToHexString(sha.ComputeHash(raw))[..12];
        }

        public bool VerifyIntegrity(bool domClean, bool scriptSafe)
        {
            if (!domClean || !scriptSafe)
            {
                _accessRevoked = true;
                return false;
            }
            return !_accessRevoked;
        }

        public string GetWatermarkStamp() => $"SWV-{_sessionToken}";
    }
}`;

  const cppSource = `#include <iostream>
#include <string>
#include <vector>

namespace secure_view {

struct RenderPolicy {
    bool allow_copy = false;
    bool allow_download = false;
    bool allow_screenshot = false;
    bool redirect_on_bypass = true;
};

class CanvasFrameBuffer {
public:
    explicit CanvasFrameBuffer(int width, int height)
        : width_(width), height_(height), pixels_(width * height, 0) {}

    void lock_surface(const RenderPolicy& policy) {
        if (!policy.allow_copy && !policy.allow_download) {
            locked_ = true;
        }
    }

    bool is_locked() const { return locked_; }
    int width() const { return width_; }
    int height() const { return height_; }

private:
    int width_;
    int height_;
    bool locked_ = true;
    std::vector<unsigned int> pixels_;
};

} // namespace secure_view

int main() {
    secure_view::RenderPolicy policy;
    secure_view::CanvasFrameBuffer frame(1440, 900);
    frame.lock_surface(policy);
    std::cout << "Surface locked: " << (frame.is_locked() ? "true" : "false") << std::endl;
    return 0;
}`;

  const txtNotes = `PROJECT REVIEW NOTES — SECUREWEBVIEW
====================================

Overview:
This workspace demonstrates protected viewing for project deliverables:
1. PDF specifications rendered via pdfjs-dist onto isolated canvases
2. Architecture diagrams & images rendered without downloadable <img> nodes
3. Source files (.txt, .cs, .cpp) drawn directly to canvas pixels

Security Rules Enforced:
- Context menu, text selection, drag-and-drop, and clipboard copy blocked
- Print media rules hide the document body if printing is invoked
- Window blur and PrintScreen activate an instant privacy curtain
- Userscripts, injected scripts, DOM tampering, and DevTools attempts
  immediately wipe memory buffers and redirect to the Access Revoked view.
`;

  const [pdfBuffer, imageBuffer] = await Promise.all([
    Promise.resolve(buildSamplePdfBuffer()),
    buildSampleDiagramBuffer(),
  ]);

  const now = Date.now();
  return [
    {
      id: `sample-pdf-${now}`,
      name: 'Architecture_Specification.pdf',
      extension: 'pdf',
      category: 'pdf',
      sizeBytes: pdfBuffer.byteLength,
      uploadedAt: now,
      mimeType: 'application/pdf',
      buffer: pdfBuffer,
      pageCount: 1,
    },
    {
      id: `sample-img-${now}`,
      name: 'Pipeline_Schematic.png',
      extension: 'png',
      category: 'image',
      sizeBytes: imageBuffer.byteLength,
      uploadedAt: now - 1000,
      mimeType: 'image/png',
      buffer: imageBuffer,
    },
    {
      id: `sample-cs-${now}`,
      name: 'VaultSessionGuard.cs',
      extension: 'cs',
      category: 'code',
      sizeBytes: new Blob([csSource]).size,
      uploadedAt: now - 2000,
      mimeType: 'text/plain',
      textContent: csSource,
      lineCount: csSource.split('\n').length,
    },
    {
      id: `sample-cpp-${now}`,
      name: 'CanvasFrameBuffer.cpp',
      extension: 'cpp',
      category: 'code',
      sizeBytes: new Blob([cppSource]).size,
      uploadedAt: now - 3000,
      mimeType: 'text/plain',
      textContent: cppSource,
      lineCount: cppSource.split('\n').length,
    },
    {
      id: `sample-txt-${now}`,
      name: 'Reviewer_Guidelines.txt',
      extension: 'txt',
      category: 'code',
      sizeBytes: new Blob([txtNotes]).size,
      uploadedAt: now - 4000,
      mimeType: 'text/plain',
      textContent: txtNotes,
      lineCount: txtNotes.split('\n').length,
    },
  ];
}
