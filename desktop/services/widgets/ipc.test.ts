import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true }, ipcMain: { handle: vi.fn() } }));
vi.mock('../../main/security.js', () => ({ RENDERER_ORIGIN: 'brain://app' }));
const { parseSnapshot } = await import('./ipc.js');

const item = { title: 'Seminar', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z', area: null, color: '#8e6fd8' };
const habit = { title: 'Walk', area: 'health', done: true, week: [true, null, false, true, true, true, true], streak: 4 };
const snapshot = (over: object = {}) => ({ days: [{ date: '2026-12-24', items: [{ ...item, ...over }], habits: [habit] }], marks: [{ date: '2026-12-24', tints: [{ area: null, color: '#8e6fd8' }] }], garden: [{ area: 'health', total: 1, fresh: 0, wood: [0, 0, 1, -5, 0, -10.5, 2], fruit: [0, -10.5, 3, 0] }], cards: [], inbox: 0 });

describe('widget snapshots', () => {
  it('accepts a day, and null for signing out', () => {
    expect(parseSnapshot(snapshot())).toEqual(snapshot());
    expect(parseSnapshot(null)).toBeNull();
  });

  it('refuses times the widgets cannot read, and anything oversized', () => {
    expect(() => parseSnapshot(snapshot({ start: '2026-12-24T09:00:00.000Z' }))).toThrow();
    expect(() => parseSnapshot(snapshot({ title: 'x'.repeat(201) }))).toThrow();
    expect(() => parseSnapshot(snapshot({ color: 'red' }))).toThrow();
    expect(() => parseSnapshot({ days: 'today' })).toThrow();
  });
});
