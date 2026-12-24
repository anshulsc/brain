import { describe, expect, it } from 'vitest';

import { CURRENT_APP, nextSwitcherOpen, parseCompanionApps } from '@/core/state/switcher';

describe('companion app switcher configuration', () => {
  it('defaults to empty when VITE_COMPANION_APPS is unset or invalid', () => {
    expect(parseCompanionApps(undefined)).toEqual([]);
    expect(parseCompanionApps('')).toEqual([]);
    expect(parseCompanionApps('not-json')).toEqual([]);
    expect(parseCompanionApps('{}')).toEqual([]);
  });

  it('parses valid companion app descriptors in declared order', () => {
    const raw = JSON.stringify([
      { id: 'gym', name: 'Workouts', note: 'Training', url: 'https://example.com/gym/' },
      { id: 'vault', name: 'Budget', note: 'Money', url: 'https://example.com/budget/' },
      { id: 'brain', name: 'Brain', note: 'Notes and habits', url: 'https://example.com/brain/' },
      { id: 'broken' },
    ]);
    const apps = parseCompanionApps(raw);
    expect(apps.map((a) => a.id)).toEqual(['gym', 'vault', 'brain']);
    expect(apps.filter((a) => a.id === CURRENT_APP)).toHaveLength(1);
  });
});

describe('the switcher open state', () => {
  it('toggles on a tap of the mark, and back', () => {
    expect(nextSwitcherOpen(false, 'peek-tap')).toBe(true);
    expect(nextSwitcherOpen(true, 'peek-tap')).toBe(false);
  });

  it('only closes on tap-outside or Escape, from either state', () => {
    expect(nextSwitcherOpen(true, 'tap-outside')).toBe(false);
    expect(nextSwitcherOpen(false, 'tap-outside')).toBe(false);
    expect(nextSwitcherOpen(true, 'escape')).toBe(false);
    expect(nextSwitcherOpen(false, 'escape')).toBe(false);
  });
});
