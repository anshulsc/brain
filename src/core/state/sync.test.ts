import { describe, expect, it } from 'vitest';

import { SYNC_LABEL, syncState } from '@/core/state/sync';

describe('syncState', () => {
  it('never claims sync while offline, however the queue stands', () => {
    expect(syncState(false, true)).toBe('offline');
    expect(syncState(false, false)).toBe('offline');
  });

  it('does not claim "Synced" on connectivity alone', () => {
    // The pre-onSnapshotsInSync behaviour: online ⇒ synced, which asserted
    // "writes reached the server" from "the network interface is up".
    expect(syncState(true, false)).toBe('syncing');
  });

  it('claims "Synced" only once Firestore reports the queue flushed', () => {
    expect(syncState(true, true)).toBe('synced');
  });

  it('has a label for every state', () => {
    for (const state of ['offline', 'syncing', 'synced'] as const) {
      expect(SYNC_LABEL[state]).toBeTruthy();
    }
  });
});
