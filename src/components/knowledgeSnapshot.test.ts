import { describe, expect, it } from 'vitest';
import { snapshotTimestampMs } from './knowledgeSnapshot';

describe('snapshotTimestampMs', () => {
  it('preserves millisecond timestamps from normalized nodes', () => {
    expect(snapshotTimestampMs(1_764_000_123_456)).toBe(1_764_000_123_456);
  });

  it('converts Firestore-style timestamps', () => {
    expect(snapshotTimestampMs({ toMillis: () => 1_764_000_123_456 })).toBe(1_764_000_123_456);
  });

  it('normalizes serialized and Date timestamps without calling arbitrary methods blindly', () => {
    expect(snapshotTimestampMs('2025-11-13T00:02:03.456Z')).toBe(1_762_992_123_456);
    expect(snapshotTimestampMs(new Date(1_764_000_123_456))).toBe(1_764_000_123_456);
    expect(snapshotTimestampMs({ toMillis: 'not-a-function' })).toBe(0);
    expect(snapshotTimestampMs({ toMillis: () => { throw new Error('malformed'); } })).toBe(0);
  });

  it('ignores pending or invalid timestamps', () => {
    expect(snapshotTimestampMs(null)).toBe(0);
    expect(snapshotTimestampMs(undefined)).toBe(0);
    expect(snapshotTimestampMs('not-a-date')).toBe(0);
    expect(snapshotTimestampMs(new Date(Number.NaN))).toBe(0);
    expect(snapshotTimestampMs(Number.NaN)).toBe(0);
  });
});
