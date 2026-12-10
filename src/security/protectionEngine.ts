import { SecurityViolation } from '../types/files';

const USERSCRIPT_GLOBALS = [
  'GM_info',
  'GM_xmlhttpRequest',
  'GM_getValue',
  'GM_setValue',
  'GM_addStyle',
  'GM_registerMenuCommand',
  'unsafeWindow',
  'GM',
  'Tampermonkey',
  'Violentmonkey',
];

/**
 * Private WeakSet inaccessible to userscripts or DOM inspection.
 * Allows pdfjs-dist / internal renderers to rasterize without tripping the extraction trap.
 */
const activeInternalRenders = new WeakSet<HTMLCanvasElement>();

export async function withInternalCanvasRender<T>(
  canvas: HTMLCanvasElement,
  fn: () => Promise<T> | T
): Promise<T> {
  activeInternalRenders.add(canvas);
  try {
    return await fn();
  } finally {
    activeInternalRenders.delete(canvas);
  }
}

export interface ProtectionCallbacks {
  onViolation: (violation: SecurityViolation) => void;
  onBlockedAction: (message: string) => void;
  onWindowBlurChange: (blurred: boolean) => void;
  onPrintScreenCurtain: () => void;
}

export function scanForUserscripts(): SecurityViolation | null {
  const win = window as unknown as Record<string, unknown>;
  for (const key of USERSCRIPT_GLOBALS) {
    if (typeof win[key] !== 'undefined') {
      return {
        code: 'USERSCRIPT_DETECTED',
        reason: `Userscript runtime global "${key}" detected in browser environment.`,
        timestamp: Date.now(),
      };
    }
  }

  const suspiciousScripts = document.querySelectorAll(
    'script[data-userscript], script[src^="chrome-extension://"], script[src^="moz-extension://"], script[src^="safari-extension://"]'
  );
  if (suspiciousScripts.length > 0) {
    return {
      code: 'USERSCRIPT_DETECTED',
      reason: 'Unauthorized browser extension or userscript node detected in DOM.',
      timestamp: Date.now(),
    };
  }

  return null;
}

export function installProtectionEngine(callbacks: ProtectionCallbacks): () => void {
  let disposed = false;

  const triggerViolation = (violation: SecurityViolation) => {
    if (disposed) return;
    disposed = true;
    callbacks.onViolation(violation);
  };

  // 1. Initial userscript scan
  const initialHit = scanForUserscripts();
  if (initialHit) {
    triggerViolation(initialHit);
    return () => {
      disposed = true;
    };
  }

  // 2. Wrap Canvas extraction APIs on protected canvases
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const origToBlob = HTMLCanvasElement.prototype.toBlob;
  const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;

  HTMLCanvasElement.prototype.toDataURL = function (
    this: HTMLCanvasElement,
    ...args: Parameters<HTMLCanvasElement['toDataURL']>
  ) {
    if (this.dataset.protectedCanvas === 'true' && !activeInternalRenders.has(this)) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted to export pixels from a protected canvas via toDataURL().',
        timestamp: Date.now(),
      });
      return 'data:,';
    }
    return origToDataURL.apply(this, args);
  };

  HTMLCanvasElement.prototype.toBlob = function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    ...rest: [type?: string, quality?: unknown]
  ) {
    if (this.dataset.protectedCanvas === 'true' && !activeInternalRenders.has(this)) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted to extract a protected canvas via toBlob().',
        timestamp: Date.now(),
      });
      callback(null);
      return;
    }
    return origToBlob.apply(this, [callback, ...rest]);
  };

  CanvasRenderingContext2D.prototype.getImageData = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<CanvasRenderingContext2D['getImageData']>
  ) {
    if (
      this.canvas &&
      this.canvas.dataset.protectedCanvas === 'true' &&
      !activeInternalRenders.has(this.canvas)
    ) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted raw pixel read via getImageData() on a protected canvas.',
        timestamp: Date.now(),
      });
      return new ImageData(1, 1);
    }
    return origGetImageData.apply(this, args);
  };

  // 3. Intercept Screen Capture API (getDisplayMedia)
  let origGetDisplayMedia: MediaDevices['getDisplayMedia'] | null = null;
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
    origGetDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    try {
      navigator.mediaDevices.getDisplayMedia = async () => {
        triggerViolation({
          code: 'SCREEN_CAPTURE_API',
          reason: 'Screen recording / getDisplayMedia() capture attempt detected.',
          timestamp: Date.now(),
        });
        throw new DOMException('Screen capture is disabled in SecureWebview.', 'NotAllowedError');
      };
    } catch {
      // Ignore if mediaDevices property is read-only
    }
  }

  // 4. DOM Mutation & Tamper Observer
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLScriptElement) {
            const src = node.getAttribute('src') || '';
            const isLocalModule =
              src.startsWith('/src/') ||
              src.startsWith('/assets/') ||
              src.startsWith('/@') ||
              src.startsWith('/node_modules/');
            if (!isLocalModule) {
              triggerViolation({
                code: 'USERSCRIPT_DETECTED',
                reason: `Runtime script injection blocked (${src || 'inline script'}).`,
                timestamp: Date.now(),
              });
            }
          } else if (node instanceof HTMLStyleElement) {
            const css = node.textContent || '';
            if (/user-select\s*:\s*(text|all|auto)/i.test(css)) {
              triggerViolation({
                code: 'DOM_TAMPERING',
                reason: 'Injected stylesheet attempting to re-enable text selection.',
                timestamp: Date.now(),
              });
            }
          }
        });

        mutation.removedNodes.forEach((node) => {
          if (
            node instanceof HTMLElement &&
            node.dataset.rootSecurityGuard === 'true' &&
            !disposed
          ) {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Root security guard element was removed from the DOM.',
              timestamp: Date.now(),
            });
          }
        });
      }

      if (mutation.type === 'attributes' && mutation.target instanceof HTMLElement) {
        const el = mutation.target;
        if (el.dataset.securityGuard === 'true' || el.dataset.rootSecurityGuard === 'true') {
          const computed = window.getComputedStyle(el);
          if (
            computed.display === 'none' ||
            computed.visibility === 'hidden' ||
            parseFloat(computed.opacity) < 0.05
          ) {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Security overlay attributes were altered to hide protection.',
              timestamp: Date.now(),
            });
          }
        }
        if (el.classList.contains('protected-surface')) {
          const us = window.getComputedStyle(el).userSelect;
          if (us === 'text' || us === 'all') {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Text selection protection style was overridden on protected surface.',
              timestamp: Date.now(),
            });
          }
        }
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'hidden', 'data-security-guard', 'data-root-security-guard'],
  });

  // 5. Periodic userscript global check
  const intervalId = window.setInterval(() => {
    const hit = scanForUserscripts();
    if (hit) {
      triggerViolation(hit);
    }
  }, 1500);

  // 6. Block Copy, Cut, Context Menu, Selection, Drag, Print
  const blockEvent = (label: string) => (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
      (e.type === 'selectstart' || e.type === 'contextmenu')
    ) {
      if (e.type === 'selectstart') return;
    }
    e.preventDefault();
    e.stopPropagation();
    callbacks.onBlockedAction(label);
  };

  const handleContextMenu = blockEvent('Right-click context menu is disabled in Protected View.');
  const handleCopy = blockEvent('Copying content is disabled.');
  const handleCut = blockEvent('Cutting content is disabled.');
  const handleDragStart = blockEvent('Dragging protected assets is disabled.');
  const handleSelectStart = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    e.preventDefault();
  };
  const handleBeforePrint = (e: Event) => {
    e.preventDefault();
    callbacks.onBlockedAction('Printing and Print-to-PDF are disabled.');
  };

  // 7. Keyboard shortcut & screenshot / DevTools detection
  const handleKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;

    // DevTools shortcuts -> immediate bypass violation & redirect
    if (
      e.key === 'F12' ||
      (ctrlOrMeta && e.shiftKey && (key === 'i' || key === 'j' || key === 'c')) ||
      (e.metaKey && e.altKey && (key === 'i' || key === 'j' || key === 'c'))
    ) {
      e.preventDefault();
      e.stopPropagation();
      triggerViolation({
        code: 'DEVTOOLS_ATTEMPT',
        reason: 'Developer inspector shortcut detected while viewing protected content.',
        timestamp: Date.now(),
      });
      return;
    }

    // PrintScreen or OS screenshot combos -> Privacy curtain + clipboard wipe + warning
    if (
      e.key === 'PrintScreen' ||
      e.code === 'PrintScreen' ||
      (e.metaKey && e.shiftKey && (key === '3' || key === '4' || key === '5' || key === 's'))
    ) {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onPrintScreenCurtain();
      callbacks.onBlockedAction('Screenshot capture attempt blocked. Viewport obscured.');
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText('').catch(() => {});
      }
      return;
    }

    // Save / Print / View Source / Copy / Cut / Select All
    if (ctrlOrMeta && ['s', 'p', 'u', 'c', 'x'].includes(key)) {
      e.preventDefault();
      e.stopPropagation();
      const messages: Record<string, string> = {
        s: 'Saving files is disabled in Protected View.',
        p: 'Printing is disabled in Protected View.',
        u: 'Source inspection is disabled in Protected View.',
        c: 'Copying content is disabled in Protected View.',
        x: 'Cutting content is disabled in Protected View.',
      };
      callbacks.onBlockedAction(messages[key] || 'Action disabled in Protected View.');
      return;
    }

    if (ctrlOrMeta && key === 'a') {
      const target = e.target as HTMLElement | null;
      if (!target || (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA')) {
        e.preventDefault();
        callbacks.onBlockedAction('Text selection is disabled in Protected View.');
      }
    }
  };

  const handleKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
      callbacks.onPrintScreenCurtain();
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText('').catch(() => {});
      }
      callbacks.onBlockedAction('Screenshot key intercepted. Viewport temporarily obscured.');
    }
  };

  const handleVisibility = () => {
    callbacks.onWindowBlurChange(document.hidden);
  };
  const handleBlur = () => {
    callbacks.onWindowBlurChange(true);
  };
  const handleFocus = () => {
    if (!document.hidden) {
      callbacks.onWindowBlurChange(false);
    }
  };

  document.addEventListener('contextmenu', handleContextMenu, true);
  document.addEventListener('copy', handleCopy, true);
  document.addEventListener('cut', handleCut, true);
  document.addEventListener('dragstart', handleDragStart, true);
  document.addEventListener('selectstart', handleSelectStart, true);
  window.addEventListener('beforeprint', handleBeforePrint, true);
  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('keyup', handleKeyUp, true);
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('blur', handleBlur);
  window.addEventListener('focus', handleFocus);

  return () => {
    disposed = true;
    observer.disconnect();
    window.clearInterval(intervalId);
    HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    HTMLCanvasElement.prototype.toBlob = origToBlob;
    CanvasRenderingContext2D.prototype.getImageData = origGetImageData;
    if (origGetDisplayMedia && navigator.mediaDevices) {
      try {
        navigator.mediaDevices.getDisplayMedia = origGetDisplayMedia;
      } catch {
        // ignore
      }
    }
    document.removeEventListener('contextmenu', handleContextMenu, true);
    document.removeEventListener('copy', handleCopy, true);
    document.removeEventListener('cut', handleCut, true);
    document.removeEventListener('dragstart', handleDragStart, true);
    document.removeEventListener('selectstart', handleSelectStart, true);
    window.removeEventListener('beforeprint', handleBeforePrint, true);
    window.removeEventListener('keydown', handleKeyDown, true);
    window.removeEventListener('keyup', handleKeyUp, true);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('blur', handleBlur);
    window.removeEventListener('focus', handleFocus);
  };
}
