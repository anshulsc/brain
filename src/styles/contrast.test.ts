import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Contrast is measured, not eyeballed (memory/reports/delivery-history.md Phase 8, accessibility pass).
 *
 * This exists because the light theme shipped with a comment asserting that the
 * area pigments "hold, because they are already muted enough to read on paper
 * as well as on charcoal" — and six of the ten did not, landing between 2.14
 * and 2.91 against the page. An amber dot nobody can see is not a muted design,
 * it is a missing one. A claim about colour that nothing checks becomes false
 * the first time somebody nudges a hex.
 */
const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

function block(marker: string): Record<string, string> {
  const start = css.indexOf(marker);
  if (start < 0) throw new Error(`tokens.css has no ${marker} block`);
  const body = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries(
    [...body.matchAll(/--(color-[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1] ?? '', m[2] ?? '']),
  );
}

const dark = block('@theme {');
const light = { ...dark, ...block(":root[data-theme='light'] {") };

const channel = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function ratio(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** WCAG AA: 4.5 for body text, 3.0 for large text and meaningful graphics. */
const TEXT = 4.5;
const GRAPHIC = 3.0;

const themes = [
  ['dark', dark],
  ['light', light],
] as const;

function colour(palette: Record<string, string>, token: string): string {
  const hex = palette[token];
  if (!hex) throw new Error(`tokens.css is missing --${token}`);
  return hex;
}

describe.each(themes)('%s theme contrast', (_name, palette) => {
  // `raised` is the harder surface in dark and `void` in light, so both are
  // checked rather than assuming which one wins.
  const surfaces = ['color-void', 'color-raised'] as const;

  it.each(['color-ink-hi', 'color-ink', 'color-ink-lo'])('%s is readable body text', (token) => {
    for (const bg of surfaces) {
      expect(ratio(colour(palette, token), colour(palette, bg))).toBeGreaterThanOrEqual(TEXT);
    }
  });

  it.each(['color-ink-faint', 'color-accent', 'color-positive', 'color-warning', 'color-negative'])(
    '%s clears the non-text floor',
    (token) => {
      for (const bg of surfaces) {
        expect(ratio(colour(palette, token), colour(palette, bg))).toBeGreaterThanOrEqual(GRAPHIC);
      }
    },
  );

  it('shows every area pigment against the page', () => {
    const areas = Object.keys(palette).filter((k) => k.startsWith('color-area-'));
    expect(areas).toHaveLength(10);

    for (const area of areas) {
      const r = ratio(colour(palette, area), colour(palette, 'color-void'));
      expect(r, `--${area} is ${r.toFixed(2)}:1 on the page`).toBeGreaterThanOrEqual(GRAPHIC);
    }
  });
});
