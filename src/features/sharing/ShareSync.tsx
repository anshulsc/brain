import { useEffect, useRef } from 'react';

import { log } from '@/core/utils/log';
import { applyAccess } from '@/core/data/mutations';
import { useEdges, useNodes } from '@/core/data/queries';
import { accessWork } from '@/core/domain/sharing';
import { toastError } from '@/core/state/toast';
import type { BrainNode } from '@/types/node';

function hasAnySharingMetadata(nodes: readonly BrainNode[]): boolean {
  for (const node of nodes) {
    if (node.shares !== undefined && Object.keys(node.shares).length > 0) return true;
    if (node.readers !== undefined && node.readers.length > 0) return true;
    if (node.editors !== undefined && node.editors.length > 0) return true;
    if (node.sharedVia !== undefined && node.sharedVia !== '') return true;
    if (node.pendingLink !== undefined && node.pendingLink !== '') return true;
  }
  return false;
}

/**
 * Keeps who-can-see-what in step with what was shared (lib/sharing.ts).
 * Reuses the shared `useNodes` / `useEdges` listeners (zero extra Firestore subscriptions)
 * and short-circuits immediately when no nodes carry sharing metadata.
 */
export default function ShareSync() {
  const nodes = useNodes();
  const edges = useEdges();
  const lastAppliedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!nodes.hydrated || !edges.hydrated) return;
    if (!hasAnySharingMetadata(nodes.data)) {
      lastAppliedKey.current = null;
      return;
    }

    const work = accessWork(nodes.data, edges.data);
    if (work.patches.length === 0 && work.links.length === 0) {
      lastAppliedKey.current = null;
      return;
    }

    const key = JSON.stringify(work);
    if (lastAppliedKey.current === key) return;
    lastAppliedKey.current = key;

    let cancelled = false;
    void applyAccess(work).catch((err: unknown) => {
      if (!cancelled) lastAppliedKey.current = null;
      log.error('could not update shared access', err);
      toastError('Could not update who can see your shared items');
    });
    return () => {
      cancelled = true;
    };
  }, [edges.data, edges.hydrated, nodes.data, nodes.hydrated]);

  return null;
}
