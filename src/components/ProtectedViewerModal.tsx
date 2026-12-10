import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Lock,
  ShieldAlert,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ProtectedFileItem } from '../types/files';
import { formatBytes, getFormatLabel } from '../utils/fileIngestion';
import {
  renderPdfDocumentToCanvases,
  renderCodeSliceToCanvas,
  getPdfPageCount,
  renderImageBufferToCanvas,
} from '../utils/canvasRenderers';

interface ProtectedViewerModalProps {
  file: ProtectedFileItem;
  sessionStamp: string;
  privacyCurtain: boolean;
  onClose: () => void;
}

const LINES_PER_CHUNK = 60;

interface CodeChunkCanvasProps {
  lines: string[];
  startIndex: number;
  extension: string;
  width: number;
  fontSize: number;
  sessionStamp: string;
}

const CodeChunkCanvas: React.FC<CodeChunkCanvasProps> = ({
  lines,
  startIndex,
  extension,
  width,
  fontSize,
  sessionStamp,
}) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    renderCodeSliceToCanvas(lines, startIndex, extension, canvas, width, sessionStamp, {
      fontSize,
      lineHeight: Math.round(fontSize * 1.62),
      padding: 20,
      showLineNumbers: true,
      isThumbnail: false,
    });
  }, [lines, startIndex, extension, width, fontSize, sessionStamp]);

  return (
    <canvas
      ref={ref}
      data-protected-canvas="true"
      className="block mx-auto pointer-events-none select-none"
    />
  );
};

export const ProtectedViewerModal: React.FC<ProtectedViewerModalProps> = ({
  file,
  sessionStamp,
  privacyCurtain,
  onClose,
}) => {
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  const [zoom, setZoom] = useState(1);
  const [totalPages, setTotalPages] = useState(
    file.category === 'pdf' ? file.pageCount || 0 : 0
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const codeChunks = useMemo(() => {
    if (file.category !== 'code' || typeof file.textContent !== 'string') return [];
    const allLines = file.textContent.split(/\r\n|\r|\n/);
    const chunks: { lines: string[]; startIndex: number }[] = [];
    for (let i = 0; i < allLines.length; i += LINES_PER_CHUNK) {
      chunks.push({
        lines: allLines.slice(i, i + LINES_PER_CHUNK),
        startIndex: i,
      });
    }
    return chunks;
  }, [file]);

  useEffect(() => {
    setZoom(1);
    setTotalPages(file.category === 'pdf' ? file.pageCount || 0 : 0);
  }, [file.id, file.category, file.pageCount]);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [onClose]);

  useEffect(() => {
    const buffer = file.buffer;
    if (file.category !== 'pdf' || !buffer || totalPages > 0) return;
    let cancelled = false;

    const loadPageCount = async () => {
      setLoading(true);
      setError(null);
      try {
        const pageCount = await getPdfPageCount(buffer);
        if (!cancelled) setTotalPages(pageCount);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to read PDF pages.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadPageCount();
    return () => {
      cancelled = true;
    };
  }, [file, totalPages]);

  useEffect(() => {
    if (file.category !== 'pdf' || !file.buffer || totalPages === 0) return;
    const canvasRefs = pdfCanvasRefs.current.slice(0, totalPages);
    if (canvasRefs.length !== totalPages || canvasRefs.some((canvas) => canvas === null)) {
      return;
    }
    const canvases = canvasRefs.filter(
      (canvas): canvas is HTMLCanvasElement => canvas !== null
    );

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    void renderPdfDocumentToCanvases(
      file.buffer,
      canvases,
      Math.round(780 * zoom),
      sessionStamp,
      controller.signal
    )
      .then((pageCount) => {
        if (!controller.signal.aborted) setTotalPages(pageCount);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to render protected PDF.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [file, totalPages, zoom, sessionStamp]);

  useEffect(() => {
    if (file.category === 'pdf' || file.category === 'code') return;
    let cancelled = false;
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const draw = async () => {
      setLoading(true);
      setError(null);
      try {
        if (file.category === 'image' && file.buffer) {
          await renderImageBufferToCanvas(
            file.buffer,
            file.mimeType,
            canvas,
            Math.round(920 * zoom),
            Math.round(680 * zoom),
            sessionStamp,
            false
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to render protected asset.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void draw();
    return () => {
      cancelled = true;
    };
  }, [file, zoom, sessionStamp]);

  const codeCanvasWidth = Math.round(860 * zoom);
  const codeFontSize = Math.round(13 * zoom);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-slate-950/95 protected-surface"
      role="dialog"
      aria-modal="true"
      aria-label={`Protected view of ${file.name}`}
    >
      {/* Viewer Top Bar */}
      <header className="flex items-center justify-between gap-4 px-5 py-3.5 bg-slate-900 border-b border-slate-800 text-slate-100 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white truncate">{file.name}</h2>
            <p className="text-xs text-slate-400 font-mono tabular-nums flex items-center gap-1.5">
              <span>{getFormatLabel(file.extension, file.category)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(file.sizeBytes)}</span>
              <span aria-hidden="true">·</span>
              <span>Read-only · No Copy · No Download</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {file.category === 'pdf' && totalPages > 0 && (
            <span className="text-xs text-slate-300 whitespace-nowrap">
              {totalPages} {totalPages === 1 ? 'page' : 'pages'} · Scroll to view
            </span>
          )}

          <div className="flex items-center gap-1 bg-slate-800 rounded-lg px-2 py-1 border border-slate-700">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))))}
              className="p-1.5 rounded text-slate-200 hover:bg-slate-700 cursor-pointer"
              aria-label="Zoom out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-mono tabular-nums text-slate-200 whitespace-nowrap">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="p-1.5 rounded text-slate-200 hover:bg-slate-700 cursor-pointer"
              aria-label="Zoom in"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
            Close
          </button>
        </div>
      </header>

      {/* Protected Canvas Viewport */}
      <div className="relative flex-1 min-h-0 overflow-auto p-6 sm:p-8">
        <div className="mx-auto flex w-max min-w-full flex-col items-center gap-5">
          {file.category === 'pdf' ? (
            <div className="flex flex-col items-center gap-5">
              {Array.from({ length: totalPages }, (_, index) => (
                <div
                  key={`${file.id}-page-${index + 1}`}
                  className="relative overflow-hidden border border-slate-700 bg-white shadow-lg"
                >
                  <canvas
                    ref={(canvas) => {
                      pdfCanvasRefs.current[index] = canvas;
                    }}
                    data-protected-canvas="true"
                    className="block pointer-events-none select-none"
                  />
                  <div
                    data-security-guard="true"
                    className="absolute inset-0 z-10 bg-transparent"
                    aria-hidden="true"
                  />
                </div>
              ))}
            </div>
          ) : file.category === 'code' ? (
            <div className="relative rounded-lg overflow-hidden border border-slate-800 bg-slate-900 shadow-none">
              {codeChunks.map((chunk) => (
                <CodeChunkCanvas
                  key={`${file.id}-${chunk.startIndex}`}
                  lines={chunk.lines}
                  startIndex={chunk.startIndex}
                  extension={file.extension}
                  width={codeCanvasWidth}
                  fontSize={codeFontSize}
                  sessionStamp={sessionStamp}
                />
              ))}
              <div
                data-security-guard="true"
                className="absolute inset-0 z-10 bg-transparent"
                aria-hidden="true"
              />
            </div>
          ) : (
            <div className="relative rounded-lg overflow-hidden border border-slate-800 bg-slate-900">
              <canvas
                ref={mainCanvasRef}
                data-protected-canvas="true"
                className="block pointer-events-none select-none"
              />
              <div
                data-security-guard="true"
                className="absolute inset-0 z-10 bg-transparent"
                aria-hidden="true"
              />
            </div>
          )}
        </div>

        {loading && (
          <div className="mt-4 text-xs text-slate-300 font-mono">
            Rasterizing protected canvas...
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-lg border border-red-800 bg-red-950/60 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* Privacy Curtain when window loses focus or PrintScreen is detected */}
        {privacyCurtain && (
          <div
            data-security-guard="true"
            className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/98 px-6 text-center text-white backdrop-blur-md"
          >
            <ShieldAlert className="w-10 h-10 text-amber-400 mb-3" />
            <h3 className="text-lg font-semibold">Protected Viewport Obscured</h3>
            <p className="mt-1.5 max-w-md text-sm text-slate-300">
              Content is automatically hidden when window focus is lost or a screen capture
              keystroke is detected. Return focus to this window to continue viewing.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
