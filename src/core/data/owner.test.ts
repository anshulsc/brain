import { describe, expect, it } from 'vitest';
import { isOwner } from '@/core/data/firebase';

describe('the owner gate', () => {
  it('admits only the owner uid', () => {
    expect(isOwner('owner-1', 'owner-1')).toBe(true);
    expect(isOwner('someone-else', 'owner-1')).toBe(false);
  });
  it('fails closed with no uid or no configured owner', () => {
    expect(isOwner(null, 'owner-1')).toBe(false);
    expect(isOwner(undefined, 'owner-1')).toBe(false);
    expect(isOwner('owner-1', '')).toBe(false);
  });
});
