import { describe, expect, it } from 'vitest';

import { cycleStart, gymStats, moneyStats, type BudgetDoc, type GymDoc } from '@/core/domain/siblings';

const NOW = new Date('2026-08-16T12:00:00');

describe('cycleStart', () => {
  it('turns the cycle over on the payday, not the 1st', () => {
    // Vault's cycleDay is 25: on the 16th you are still in July's cycle.
    expect(cycleStart(25, new Date('2026-08-16T12:00:00'))).toBe('2026-07-25');
    expect(cycleStart(25, new Date('2026-08-25T00:30:00'))).toBe('2026-08-25');
    expect(cycleStart(25, new Date('2026-08-26T12:00:00'))).toBe('2026-08-25');
  });

  it('rolls back across a year boundary', () => {
    expect(cycleStart(25, new Date('2026-01-04T12:00:00'))).toBe('2025-12-25');
  });

  it('clamps a day that will not fit every month', () => {
    // A cycleDay of 31 would skip February entirely.
    expect(cycleStart(31, new Date('2026-03-15T12:00:00'))).toBe('2026-02-28');
    expect(cycleStart(0, new Date('2026-03-15T12:00:00'))).toBe('2026-03-01');
  });
});

describe('gymStats', () => {
  const doc: GymDoc = {
    workouts: {
      '2026-08-15': {
        dayType: 'Pull',
        exercises: [
          { name: 'Lat Pulldown', sets: [{ weight: 56, reps: 12 }, { weight: 56, reps: 9 }] },
          // Real shape from the gym app: a load recorded before the reps.
          { name: 'Machine Row', sets: [{ weight: 52 }] },
        ],
      },
      '2026-08-11': { dayType: 'Push', exercises: [{ sets: [{ weight: 40, reps: 10 }] }] },
      // 30 days back — inside the month window, outside the week.
      '2026-07-30': { dayType: 'Legs', exercises: [{ sets: [{ weight: 100, reps: 5 }] }] },
      // Old enough to fall out of both windows.
      '2026-05-22': { dayType: 'Pull', exercises: [{ sets: [{ weight: 999, reps: 9 }] }] },
      rubbish: { dayType: 'nope' },
    },
  };

  it('counts only the last seven days towards weekly volume', () => {
    const s = gymStats(doc, NOW);
    expect(s.last7).toBe(2);
    expect(s.volume7).toBe(56 * 12 + 56 * 9 + 40 * 10); // 672 + 504 + 400
  });

  it('excludes a weight-without-reps set rather than counting it as zero', () => {
    expect(gymStats(doc, NOW).incompleteSets).toBe(1);
  });

  it('counts the month window and the all-time day count', () => {
    const s = gymStats(doc, NOW);
    expect(s.last30).toBe(3); // 08-15, 08-11, 07-30 — not 05-22
    expect(s.days).toBe(4); // 'rubbish' is not a date
  });

  it('reports the most recent session', () => {
    expect(gymStats(doc, NOW).last).toEqual({ date: '2026-08-15', dayType: 'Pull' });
  });

  it('survives an empty or unfamiliar document', () => {
    expect(gymStats({}, NOW)).toMatchObject({ days: 0, last: null, volume7: 0 });
  });
});

describe('moneyStats', () => {
  const doc: BudgetDoc = {
    data: {
      cycleDay: 25,
      cats: [
        { id: 'rent', name: 'Rent', budget: 313 },
        { id: 'groceries', name: 'Groceries', budget: 120 },
      ],
      exp: {
        '2026-08': {
          '2026-08-01': {
            a: { amt: 0.89, cat: 'groceries' },
            b: { amt: 2.5, cat: 'groceries' },
          },
          // After today — a future-dated entry must not count.
          '2026-08-30': { c: { amt: 500, cat: 'rent' } },
        },
        '2026-07': {
          '2026-07-26': { d: { amt: 313, cat: 'rent' } }, // inside the cycle
          '2026-07-02': { e: { amt: 99, cat: 'rent' } }, // before the cycle started
        },
      },
    },
  };

  it('sums the current payday cycle, not the calendar month', () => {
    const s = moneyStats(doc, NOW);
    expect(s?.cycleStart).toBe('2026-07-25');
    expect(s?.spent).toBe(316); // 0.89 + 2.5 + 313, rounded
  });

  it('totals the budget across categories', () => {
    expect(moneyStats(doc, NOW)?.budget).toBe(433);
  });

  it('names the biggest category using its label, not its id', () => {
    expect(moneyStats(doc, NOW)?.top).toEqual({ name: 'Rent', amount: 313 });
  });

  it('returns null when there is no data to read', () => {
    expect(moneyStats({}, NOW)).toBeNull();
  });
});
