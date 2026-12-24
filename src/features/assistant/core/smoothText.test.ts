import { describe, expect, it } from 'vitest';

import { nextReveal } from './smoothText';

const REPLY = 'Two things are due before Sunday, and one of them is blocked. '.repeat(40).trim();

describe('nextReveal', () => {
  it('moves forward on every tick, ends on a word, and arrives', () => {
    let shown = 0;
    let ticks = 0;
    while (shown < REPLY.length) {
      const next = nextReveal(REPLY, shown, 32);
      expect(next).toBeGreaterThan(shown);
      expect(next === REPLY.length || /\s/.test(REPLY.charAt(next))).toBe(true);
      shown = next;
      ticks += 1;
    }
    expect(shown).toBe(REPLY.length);
    // 2,480 characters landing at once are read out in under two seconds.
    expect(ticks * 32).toBeLessThan(2000);
  });

  it('shows a word that is still arriving rather than waiting for its end', () => {
    expect(nextReveal('Launch', 0, 32)).toBe(6);
  });

  it('settles when the final text is shorter than what was streamed', () => {
    expect(nextReveal('Done.', 9, 32)).toBe(5);
  });
});
