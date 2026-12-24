export const RENDERER_ORIGIN = 'brain://app';

/** Not `url.origin`: Node reports the origin of any non-web scheme as the string "null". */
export function isRendererUrl(url: URL): boolean {
  return `${url.protocol}//${url.host}` === RENDERER_ORIGIN;
}

export const DESKTOP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: https:",
  "media-src 'self' blob:",
  'connect-src https: wss:',
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-src brain-visual:",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export function safeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}
