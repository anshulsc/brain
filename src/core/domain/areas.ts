import type { AreaId } from '@/types/node';

/**
 * Area → pigment and label. Kept out of the component file so that file exports
 * only components and Fast Refresh keeps working.
 *
 * Colour normally encodes life area; graph sharing colors are the documented
 * exception (ADR 0014). Pigments are muted earth — clay, moss, slate-blue,
 * ochre, terracotta, sage, plum, sand, rust — never saturated (DESIGN.md §2).
 */
export const AREA_COLOR: Record<AreaId, string> = {
  research: 'var(--color-area-research)',
  learning: 'var(--color-area-learning)',
  career: 'var(--color-area-career)',
  health: 'var(--color-area-health)',
  money: 'var(--color-area-money)',
  craft: 'var(--color-area-craft)',
  culture: 'var(--color-area-culture)',
  admin: 'var(--color-area-admin)',
  self: 'var(--color-area-self)',
  people: 'var(--color-area-people)',
};

export const AREA_LABEL: Record<AreaId, string> = {
  research: 'Research',
  learning: 'Learning',
  career: 'Career',
  health: 'Health & Body',
  money: 'Money',
  craft: 'Craft & Projects',
  culture: 'Culture & Media',
  admin: 'Admin & Life',
  self: 'Self & Philosophy',
  people: 'People',
};

/* ── Canvas ───────────────────────────────────────────────────────────────
   Canvas cannot read `var(--color-…)`, so every colour a canvas paints is
   resolved from the document once, at mount, into a plain lookup — reading
   them per frame is a layout query per frame. Both canvas surfaces (the graph
   and the garden) need the same table, so it lives here rather than in either
   of them.

   The `__` keys are the non-area colours; they are here rather than as hex
   literals in a draw loop so the canvases still obey "tokens only"
   (CLAUDE.md §Code and UI). */

const CANVAS_VARS: Record<string, string> = {
  __accent: '--color-accent',
  __hair: '--color-ink-lo',
  __ink: '--color-ink-hi',
  __label: '--color-ink',
  __faint: '--color-ink-faint',
  __sharedIn: '--color-accent',
  __sharedOut: '--color-warning',
};

export type Palette = Record<string, string>;

export function resolvePalette(): Palette {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const fallback = read('--color-ink-lo') || '#7a766f';

  const out: Palette = {};
  for (const [key, varName] of Object.entries(CANVAS_VARS)) out[key] = read(varName) || fallback;
  for (const [area, value] of Object.entries(AREA_COLOR)) {
    out[area] = read(value.replace(/^var\(|\)$/g, '')) || fallback;
  }
  out.__fallback = fallback;
  return out;
}
