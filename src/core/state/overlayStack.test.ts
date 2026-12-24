import { describe, expect, it } from 'vitest';

import { isTopmostOverlay, mountOverlay, unmountOverlay } from '@/core/state/overlayStack';

/**
 * Esc ordering is the whole contract: with a node panel open and a dialog over
 * it, Escape must close the dialog, then (next press) the panel — never the
 * panel first, and never both (lib/overlayStack.ts explains why registration
 * order could not be trusted to get this right).
 */
describe('the overlay stack', () => {
  it('makes the most recently mounted overlay the topmost', () => {
    const panel = mountOverlay();
    const palette = mountOverlay();
    expect(isTopmostOverlay(palette)).toBe(true);
    expect(isTopmostOverlay(panel)).toBe(false);
    unmountOverlay(palette);
    unmountOverlay(panel);
  });

  it('hands the key back down as overlays close, one per Escape', () => {
    const panel = mountOverlay();
    const palette = mountOverlay();
    // First Escape: the palette only. The panel is still open underneath.
    expect(isTopmostOverlay(panel)).toBe(false);
    unmountOverlay(palette);
    // Second Escape: now the panel is topmost and may close.
    expect(isTopmostOverlay(panel)).toBe(true);
    unmountOverlay(panel);
  });

  it('sees a single overlay as topmost', () => {
    const only = mountOverlay();
    expect(isTopmostOverlay(only)).toBe(true);
    unmountOverlay(only);
  });

  it('survives unmounting a buried overlay out of order', () => {
    const a = mountOverlay();
    const b = mountOverlay();
    const c = mountOverlay();
    // React does not promise child-unmount order; a buried overlay may go first.
    unmountOverlay(b);
    expect(isTopmostOverlay(c)).toBe(true);
    expect(isTopmostOverlay(a)).toBe(false);
    unmountOverlay(c);
    expect(isTopmostOverlay(a)).toBe(true);
    unmountOverlay(a);
  });

  it('ignores a double unmount — closing twice must not corrupt the stack', () => {
    const a = mountOverlay();
    unmountOverlay(a);
    unmountOverlay(a);
    const b = mountOverlay();
    expect(isTopmostOverlay(b)).toBe(true);
    expect(isTopmostOverlay(a)).toBe(false);
    unmountOverlay(b);
  });
});
