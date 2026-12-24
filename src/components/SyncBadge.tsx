import { useEffect, useState } from 'react';
import { Cloud, CloudOff } from 'lucide-react';

import { SYNC_LABEL, syncState } from '@/core/state/sync';

/**
 * Firestore's offline queue is silent by design: a write with no network looks
 * identical to a write with one. The gym tracker and Vault both learned to show
 * this in the header, and the definition of done requires the offline state to
 * be visible (ADR 0002 §F3, CLAUDE.md §Verification and scope).
 *
 * Deliberately not a toast and not a banner — a 16px mark that changes state.
 *
 * "Synced" is asserted by Firestore (onSnapshotsInSync — the local queue has
 * flushed), not by connectivity: navigator.onLine only governs the offline
 * state. The listener is imported dynamically so the Firestore SDK stays out
 * of the login shell (ADR 0001 §6).
 */
export function SyncBadge() {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [flushed, setFlushed] = useState(false);

  useEffect(() => {
    const up = () => { setOnline(true); };
    const down = () => { setOnline(false); };
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  useEffect(() => {
    let cancel: (() => void) | undefined;
    let alive = true;
    void import('@/core/data/queries').then((m) => {
      if (alive) cancel = m.watchSynced(() => { setFlushed(true); });
    });
    return () => {
      alive = false;
      cancel?.();
    };
  }, []);

  const state = syncState(online, flushed);
  const label = SYNC_LABEL[state];

  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className="grid place-items-center size-9 text-ink-faint"
    >
      {state === 'offline' ? (
        <CloudOff size={15} strokeWidth={1.5} className="text-warning" />
      ) : (
        <Cloud
          size={15}
          strokeWidth={1.5}
          className={state === 'syncing' ? 'text-ink-lo' : undefined}
        />
      )}
    </span>
  );
}
