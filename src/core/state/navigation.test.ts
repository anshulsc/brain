import { describe, expect, it } from 'vitest';
import { hasPreviousRoute } from '@/core/state/navigation';

describe('BackButton history', () => {
  it('goes back only inside the existing app history', () => {
    expect(hasPreviousRoute({ idx: 1 })).toBe(true);
    expect(hasPreviousRoute({ idx: 5 })).toBe(true);
    expect(hasPreviousRoute({ idx: 0 })).toBe(false);
    expect(hasPreviousRoute({ idx: '1' })).toBe(false);
    expect(hasPreviousRoute(null)).toBe(false);
  });
});
