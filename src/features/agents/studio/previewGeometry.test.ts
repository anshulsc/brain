import { describe, expect, it } from 'vitest';
import { normalizePreviewBounds, samePreviewBounds } from './previewGeometry';

describe('preview native bounds', () => {
  it('normalizes once and treats identical resize ticks as equal', () => {
    const normalized = normalizePreviewBounds({ x: 1.2, y: 2.4, width: 500.2, height: 300.4 });
    expect(normalized).toEqual({ x: 1, y: 2, width: 500, height: 300 });
    for (let index = 0; index < 20; index += 1) {
      expect(samePreviewBounds(normalized, normalizePreviewBounds({ x: 1, y: 2, width: 500, height: 300 }))).toBe(true);
    }
  });

  it('distinguishes changed and hidden bounds', () => {
    expect(samePreviewBounds(null, null)).toBe(true);
    expect(samePreviewBounds(null, { x: 0, y: 0, width: 10, height: 10 })).toBe(false);
    expect(
      samePreviewBounds(
        { x: 0, y: 0, width: 10, height: 10 },
        { x: 0, y: 0, width: 20, height: 10 },
      ),
    ).toBe(false);
  });
});
