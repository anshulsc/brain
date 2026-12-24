import { describe, expect, it } from 'vitest';

import { counterFor, derivedProgress } from '@/core/domain/progress';

describe('derivedProgress', () => {
  it('derives a course from its lecture count', () => {
    // The case this exists for: 3 of 14 read as 14% because `progress` was
    // stale while `lecturesDone` had moved on.
    expect(derivedProgress('course', { lecturesDone: 3, totalLectures: 14 })).toBe(0.21);
    expect(derivedProgress('course', { lecturesDone: 0, totalLectures: 14 })).toBe(0);
    expect(derivedProgress('course', { lecturesDone: 14, totalLectures: 14 })).toBe(1);
  });

  it('derives a book from its page count', () => {
    expect(derivedProgress('book', { pagesRead: 50, totalPages: 200 })).toBe(0.25);
  });

  it('rounds to whole percent, because that is what the editor round-trips', () => {
    // 2/14 is 0.1428…; storing that would degrade to 0.14 on the next save.
    expect(derivedProgress('course', { lecturesDone: 2, totalLectures: 14 })).toBe(0.14);
  });

  it('reads counts that arrived from a form as strings', () => {
    expect(derivedProgress('course', { lecturesDone: '3', totalLectures: '14' })).toBe(0.21);
  });

  it('declines to guess when the counts say nothing', () => {
    expect(derivedProgress('course', {})).toBeUndefined();
    expect(derivedProgress('course', { lecturesDone: 3 })).toBeUndefined();
    // A total of zero is unknown, not "0% done".
    expect(derivedProgress('course', { lecturesDone: 0, totalLectures: 0 })).toBeUndefined();
    expect(derivedProgress('course', { lecturesDone: 'soon', totalLectures: 14 })).toBeUndefined();
  });

  it('never exceeds 1 when the count overshoots the total', () => {
    expect(derivedProgress('course', { lecturesDone: 20, totalLectures: 14 })).toBe(1);
  });

  it('leaves uncounted types to the manual percent', () => {
    expect(derivedProgress('project', { nextAction: 'ship' })).toBeUndefined();
    expect(derivedProgress('task', {})).toBeUndefined();
    expect(counterFor('project')).toBeUndefined();
    expect(counterFor('course')).toEqual(['lecturesDone', 'totalLectures']);
  });
});
