import { describe, expect, it } from 'vitest';
import { DESKTOP_CSP, isRendererUrl, safeExternalUrl } from './security.js';

describe('safeExternalUrl', () => {
  it('allows ordinary web links in the system browser', () => {
    expect(safeExternalUrl('https://example.com/brain/')).toBe(
      'https://example.com/brain/',
    );
    expect(safeExternalUrl('http://localhost:5173')).toBe('http://localhost:5173/');
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'brain://app/index.html', 'not a url'])(
    'rejects non-web navigation: %s',
    (url) => {
      expect(safeExternalUrl(url)).toBeNull();
    },
  );
});

describe('DESKTOP_CSP', () => {
  it('permits generated audio but not remote media', () => {
    expect(DESKTOP_CSP).toContain("media-src 'self' blob:");
    expect(DESKTOP_CSP).not.toContain('media-src https:');
  });
});

describe('isRendererUrl', () => {
  it('serves the app origin and nothing else', () => {
    expect(isRendererUrl(new URL('brain://app/index.html'))).toBe(true);
    expect(isRendererUrl(new URL('brain://other/index.html'))).toBe(false);
    expect(isRendererUrl(new URL('https://app/index.html'))).toBe(false);
  });
});
