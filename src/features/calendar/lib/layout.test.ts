import { describe, expect, it } from 'vitest';
import type { CalendarEntry } from './entries';
import { firstGap, layoutDay, layoutSpans, MIN_BLOCK_MINUTES } from './layout';

const day = new Date(2026, 11, 24);
const entry = (key: string, start: [number, number], end: [number, number], endDay = 24): CalendarEntry =>
  ({ key, start: new Date(2026, 11, 24, ...start), end: new Date(2026, 11, endDay, ...end) }) as CalendarEntry;
const columns = (entries: CalendarEntry[]) =>
  Object.fromEntries(layoutDay(entries, day).map((block) => [block.entry.key, `${String(block.column + 1)}/${String(block.columns)}`]));

describe('a day of timed entries', () => {
  it('puts overlapping entries side by side and gives the rest the full width', () => {
    expect(columns([entry('a', [9, 0], [11, 0]), entry('b', [10, 0], [12, 0]), entry('c', [12, 0], [13, 0])]))
      .toEqual({ a: '1/2', b: '2/2', c: '1/1' });
  });

  it('reuses a column once it is free', () => {
    expect(columns([entry('long', [9, 0], [12, 0]), entry('one', [9, 0], [10, 0]), entry('two', [10, 0], [11, 0])]))
      .toEqual({ long: '1/2', one: '2/2', two: '2/2' });
  });

  it('separates short entries that would touch at their smallest drawn height', () => {
    expect(columns([entry('a', [9, 0], [9, 5]), entry('b', [9, 10], [9, 15])])).toEqual({ a: '1/2', b: '2/2' });
  });

  it('keeps blocks inside the day', () => {
    const [overnight] = layoutDay([entry('night', [22, 0], [2, 0], 25)], day);
    expect(overnight).toMatchObject({ top: 1320, height: 120 });
    const [late] = layoutDay([entry('late', [23, 55], [23, 59])], day);
    expect((late?.top ?? 0) + (late?.height ?? 0)).toBeLessThanOrEqual(1440);
    expect(late?.height).toBe(MIN_BLOCK_MINUTES);
  });
});

describe('the name of a plan block', () => {
  const gap = (...events: CalendarEntry[]) => {
    const [plan] = layoutDay([entry('plan', [9, 0], [12, 0])], day);
    const at = plan && firstGap(plan, layoutDay(events, day));
    return typeof at === 'number' ? at / 60 : at;
  };

  it('stands at the top unless an event is there, then in the first free half hour', () => {
    expect(gap()).toBe(9);
    expect(gap(entry('before', [7, 0], [9, 0]), entry('later', [9, 30], [10, 0]))).toBe(9);
    expect(gap(entry('a', [8, 30], [9, 30]), entry('b', [9, 45], [11, 0]))).toBe(11);
    expect(gap(entry('a', [9, 0], [9, 40]))).toBe(10);
  });

  it('gives way when events fill the block', () => {
    expect(gap(entry('a', [9, 0], [11, 45]))).toBeNull();
  });
});

describe('entries drawn across days', () => {
  const monday = new Date(2026, 11, 21);
  const days = (key: string, from: number, to: number): CalendarEntry =>
    ({ key, title: key, allDay: true, start: new Date(2026, 11, from), end: new Date(2026, 11, to) }) as CalendarEntry;
  const week = (entries: CalendarEntry[]) => layoutSpans(entries, monday, 7);

  it('covers every day up to its exclusive end', () => {
    expect(week([days('trip', 25, 28)])).toMatchObject([{ from: 4, to: 6, before: false, after: false }]);
    expect(week([days('eve', 24, 25)])).toMatchObject([{ from: 3, to: 3 }]);
  });

  it('cuts what reaches past the week, and says on which side', () => {
    expect(week([days('sprint', 15, 23)])).toMatchObject([{ from: 0, to: 1, before: true, after: false }]);
    expect(week([days('holiday', 26, 31)])).toMatchObject([{ from: 5, to: 6, before: false, after: true }]);
    expect(week([days('last week', 14, 21), days('next week', 28, 29)])).toEqual([]);
  });

  it('gives overlapping entries their own lane and reuses a free one', () => {
    const lanes = Object.fromEntries(week([days('long', 21, 25), days('short', 22, 23), days('later', 25, 26)]).map((span) => [span.entry.key, span.lane]));
    expect(lanes).toEqual({ long: 0, short: 1, later: 0 });
  });

  it('keeps an entry with no length on its own day', () => {
    expect(layoutSpans([entry('moment', [0, 0], [0, 0])], monday, 7)).toMatchObject([{ from: 3, to: 3 }]);
  });
});
