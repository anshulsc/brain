import { beforeEach, describe, expect, it, vi } from 'vitest';

// A localStorage stub rather than jsdom: ADR 0001 §1 says no component testing
// in v1, and this module's contract is "the start instant survives a reload",
// which a Map models exactly. Hoisted because `session.ts` reads storage at
// import time — that read is the behaviour under test.
vi.hoisted(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => { store.clear(); },
    },
  });
});

import { clock, duration, isTimeable, minutesSince, useSession } from '@/core/state/session';

const KEY = 'brain_session';

beforeEach(() => {
  localStorage.clear();
  useSession.setState({ running: null });
});

describe('elapsed time', () => {
  it('is derived from the start instant, never accumulated', () => {
    const start = Date.parse('2026-08-16T09:00:00Z');

    // The whole point: a tab asleep for two hours still reports two hours.
    expect(minutesSince(start, start + 2 * 3600_000)).toBe(120);
    expect(minutesSince(start, start + 90_000)).toBe(2); // rounds to nearest
    expect(minutesSince(start, start - 5000)).toBe(0); // a clock that went backwards
  });

  it('formats a running clock and a filed duration differently', () => {
    const start = Date.parse('2026-08-16T09:00:00Z');
    expect(clock(start, start + 61_000)).toBe('1:01');
    expect(clock(start, start + 3_845_000)).toBe('1:04:05');

    expect(duration(45)).toBe('45m');
    expect(duration(60)).toBe('1h');
    expect(duration(125)).toBe('2h 05m');
  });
});

describe('the running session', () => {
  it('survives a reload by living in localStorage', () => {
    useSession.getState().start('node-1', 'Deep Learning');

    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    expect(stored).toMatchObject({ nodeId: 'node-1', title: 'Deep Learning' });

    // What a fresh page load does.
    useSession.setState({ running: null });
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it('hands back what it measured and clears itself on stop', () => {
    useSession.getState().start('node-1', 'Deep Learning');
    const done = useSession.getState().stop();

    expect(done?.session.nodeId).toBe('node-1');
    expect(done?.minutes).toBe(0);
    expect(useSession.getState().running).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();

    // Stopping nothing is not an error, and files nothing.
    expect(useSession.getState().stop()).toBeNull();
  });

  it('starting again replaces the running session rather than adding one', () => {
    useSession.getState().start('a', 'A');
    useSession.getState().start('b', 'B');
    expect(useSession.getState().running?.nodeId).toBe('b');
  });

  it('reads back only a complete stored session', async () => {
    localStorage.setItem(KEY, '{"nodeId":"a"}'); // half-written: no startedAt
    vi.resetModules();
    const half = await import('@/core/state/session');
    expect(half.useSession.getState().running).toBeNull();

    localStorage.setItem(KEY, JSON.stringify({ nodeId: 'a', title: 'A', startedAt: 1 }));
    vi.resetModules();
    const whole = await import('@/core/state/session');
    expect(whole.useSession.getState().running?.nodeId).toBe('a');
  });
});

describe('isTimeable', () => {
  it('excludes what is ticked or referenced rather than worked on', () => {
    expect(isTimeable('course')).toBe(true);
    expect(isTimeable('paper')).toBe(true);
    expect(isTimeable('document')).toBe(true);
    expect(isTimeable('habit')).toBe(false);
    expect(isTimeable('person')).toBe(false);
    expect(isTimeable('ritual')).toBe(false);
  });
});
