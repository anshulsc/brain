import { readdirSync, readFileSync, realpathSync, rmSync, statSync, type Dirent } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export const VISUAL_SCHEME = 'brain-visual';
export const MAX_VISUAL_BYTES = 512 * 1024;

const SAFE_DISPATCH_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const SAFE_VISUAL_FILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.html$/;

/**
 * Zero-network CSP for agent-generated inline chat visuals:
 * allows inline styles/scripts and inline SVG/data-URL images only; blocks all network egress,
 * media, forms, objects, and external framing.
 */
export const VISUAL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'frame-ancestors brain://app http://localhost:* http://127.0.0.1:*',
].join('; ');

const VISUAL_HOST_SHIM = `
<style id="brain-visual-theme">
  :root {
    color-scheme: dark;
    --background: #141416;
    --foreground: #ececef;
    --card: #1b1c20;
    --card-foreground: #ececef;
    --muted: #24262b;
    --muted-foreground: #9ca0ab;
    --accent: #d97757;
    --accent-foreground: #141416;
    --border: rgba(255,255,255,0.1);
    --positive: #34d399;
    --negative: #f87171;
    --warning: #fbbf24;
    --chart-1: #d97757;
    --chart-2: #60a5fa;
    --chart-3: #34d399;
    --chart-4: #fbbf24;
    --chart-5: #c084fc;
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--background);
    color: var(--foreground);
    font-family: var(--font-sans);
    overflow-x: auto;
  }
</style>
<script>
(function () {
  var frameId = new URLSearchParams(location.search).get('fid') || '';
  function reportHeight() {
    var h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (h > 0 && window.parent) {
      window.parent.postMessage({ type: 'brain-visual:resize', fid: frameId, height: Math.min(h, 2400) }, '*');
    }
  }
  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (d && d.type === 'brain-visual:theme' && d.tokens && typeof d.tokens === 'object') {
      var root = document.documentElement;
      if (d.scheme === 'light' || d.scheme === 'dark') root.style.colorScheme = d.scheme;
      for (var k in d.tokens) {
        if (Object.prototype.hasOwnProperty.call(d.tokens, k) && k.indexOf('--') === 0) {
          root.style.setProperty(k, String(d.tokens[k]));
        }
      }
    }
  });
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(reportHeight);
    ro.observe(document.documentElement);
  }
  window.addEventListener('load', reportHeight);
  setTimeout(reportHeight, 80);
})();
</script>`;

export function isValidVisualRoute(dispatchId: string, filename: string): boolean {
  return (
    SAFE_DISPATCH_ID_RE.test(dispatchId) &&
    SAFE_VISUAL_FILE_RE.test(filename) &&
    !filename.includes('..')
  );
}

export function wrapVisualHtml(rawHtml: string): string {
  const headIdx = rawHtml.search(/<head[^>]*>/i);
  if (headIdx >= 0) {
    const closeTag = rawHtml.indexOf('>', headIdx);
    if (closeTag >= 0) {
      return `${rawHtml.slice(0, closeTag + 1)}${VISUAL_HOST_SHIM}${rawHtml.slice(closeTag + 1)}`;
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8">${VISUAL_HOST_SHIM}</head><body>${rawHtml}</body></html>`;
}

/**
 * Safely resolves and reads a sandboxed chat visual HTML artifact from `visualsRoot/<dispatchId>/<file>`.
 * Returns an HTTP status + wrapped HTML body (never allowing path traversal or oversized payloads).
 */
export function resolveVisualAsset(
  visualsRoot: string,
  requestUrl: string,
): { status: number; body: string; contentType: string } {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return { status: 400, body: 'Invalid visual URL', contentType: 'text/plain; charset=utf-8' };
  }
  if (url.protocol !== `${VISUAL_SCHEME}:` || url.host !== 'asset') {
    return { status: 404, body: 'Not found', contentType: 'text/plain; charset=utf-8' };
  }

  const segments = url.pathname.replace(/^\/+/, '').split('/');
  if (segments.length !== 2) {
    return { status: 400, body: 'Malformed visual path', contentType: 'text/plain; charset=utf-8' };
  }
  let dispatchId: string;
  let filename: string;
  try {
    dispatchId = decodeURIComponent(segments[0] ?? '');
    filename = decodeURIComponent(segments[1] ?? '');
  } catch {
    return { status: 400, body: 'Bad path encoding', contentType: 'text/plain; charset=utf-8' };
  }
  if (!isValidVisualRoute(dispatchId, filename)) {
    return { status: 403, body: 'Forbidden visual path', contentType: 'text/plain; charset=utf-8' };
  }

  const root = resolve(visualsRoot);
  const dispatchDir = resolve(root, dispatchId);
  const target = resolve(dispatchDir, filename);
  if (!target.startsWith(`${dispatchDir}${sep}`)) {
    return {
      status: 404,
      body: 'Visual artifact not found',
      contentType: 'text/plain; charset=utf-8',
    };
  }

  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(target);
    if (!realTarget.startsWith(`${realRoot}${sep}`)) {
      return {
        status: 403,
        body: 'Forbidden visual symlink',
        contentType: 'text/plain; charset=utf-8',
      };
    }

    const stat = statSync(realTarget);
    if (!stat.isFile() || stat.size > MAX_VISUAL_BYTES) {
      return {
        status: 413,
        body: 'Visual artifact exceeds 512 KB limit',
        contentType: 'text/plain; charset=utf-8',
      };
    }

    const rawHtml = readFileSync(realTarget, 'utf8');
    return {
      status: 200,
      body: wrapVisualHtml(rawHtml),
      contentType: 'text/html; charset=utf-8',
    };
  } catch (error) {
    const missing =
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
    return {
      status: missing ? 404 : 500,
      body: missing ? 'Visual artifact not found' : 'Visual artifact could not be read',
      contentType: 'text/plain; charset=utf-8',
    };
  }
}

/** Builds the Electron `protocol.handle('brain-visual', ...)` responder. */
export function serveVisualProtocol(visualsRoot: string, request: Request): Response {
  const resolved = resolveVisualAsset(visualsRoot, request.url);
  return new Response(resolved.body, {
    status: resolved.status,
    headers: {
      'Content-Type': resolved.contentType,
      'Content-Security-Policy': VISUAL_CSP,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function dispatchVisualDir(visualsRoot: string, dispatchId: string): string {
  return join(resolve(visualsRoot), dispatchId);
}

export function pruneOrphanVisualDirs(
  visualsRoot: string,
  activeDispatchIds: ReadonlySet<string>,
): number {
  let entries: Dirent[];
  try {
    entries = readdirSync(visualsRoot, { withFileTypes: true });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return 0;
    }
    throw error;
  }

  let pruned = 0;
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      !SAFE_DISPATCH_ID_RE.test(entry.name) ||
      activeDispatchIds.has(entry.name)
    ) {
      continue;
    }
    rmSync(join(resolve(visualsRoot), entry.name), { recursive: true, force: true });
    pruned += 1;
  }
  return pruned;
}
