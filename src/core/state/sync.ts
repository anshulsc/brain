/**
 * The sync badge's state mapping, kept pure so it can be tested without a DOM
 * (component tests need jsdom, which is not installed — vitest runs in node).
 *
 * Three states, and the middle one is the point: "Synced" is asserted only
 * after Firestore itself reports the local queue flushed (onSnapshotsInSync,
 * wired in `watchSynced` in lib/queries). navigator.onLine alone says the
 * network is up, not that our writes reached the server — after a reload with
 * a queued write the two disagree, and the old badge lied by showing "Synced".
 */
export type SyncState = 'offline' | 'syncing' | 'synced';

export function syncState(online: boolean, flushed: boolean): SyncState {
  if (!online) return 'offline';
  return flushed ? 'synced' : 'syncing';
}

export const SYNC_LABEL: Record<SyncState, string> = {
  offline: 'Offline — changes are queued',
  syncing: 'Syncing…',
  synced: 'Synced',
};
