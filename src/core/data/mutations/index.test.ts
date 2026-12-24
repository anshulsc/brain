import { describe, expect, it } from 'vitest';

import { resolveNewNodeId } from '@/core/data/mutations';

describe('resolveNewNodeId', () => {
  it('preserves a validated caller-supplied deterministic id', () => {
    expect(resolveNewNodeId('daily_2026-11-29')).toBe('daily_2026-11-29');
  });

  it('generates a regular node id when no id is supplied', () => {
    expect(resolveNewNodeId()).toMatch(/^[\w-]{12}$/);
  });

  it.each(['', 'nested/id', '.', '..', 'x'.repeat(1501)])('rejects invalid id %j', (id) => {
    expect(() => { resolveNewNodeId(id); }).toThrow();
  });
});
