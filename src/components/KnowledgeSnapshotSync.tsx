import { useEffect, useRef } from 'react';

import { useNodes } from '@/core/data/queries';
import { orchestrationBridge } from '@/core/desktop/orchestrationBridge';
import { useMemory } from '@/features/assistant/core/memory';
import { snapshotTimestampMs } from './knowledgeSnapshot';

export function KnowledgeSnapshotSync() {
  const { data: nodes } = useNodes();
  const memories = useMemory((state) => state.memories);

  const lastFingerprintRef = useRef<string | null>(null);

  useEffect(() => {
    const activeNodes = nodes.filter((node) => !node.archived);
    const activeMemories = memories.filter((memory) => memory.status === 'active');
    const nodeUpdatedAt = activeNodes.reduce(
      (latest, node) => Math.max(latest, snapshotTimestampMs(node.updatedAt)),
      0,
    );
    const memoryUpdatedAt = activeMemories.reduce(
      (latest, memory) => Math.max(latest, memory.observedAt || memory.at),
      0,
    );
    const fingerprint = `${String(activeNodes.length)}:${String(nodeUpdatedAt)}:${String(activeMemories.length)}:${String(memoryUpdatedAt)}`;
    if (lastFingerprintRef.current === fingerprint) return;

    const timer = window.setTimeout(() => {
      void orchestrationBridge().syncKnowledgeSnapshot({
        updatedAt: Date.now(),
        nodes: activeNodes.slice(0, 2_000).map((node) => ({
          id: node.id,
          type: node.type,
          title: node.title,
          tags: node.tags,
          areas: node.areas,
          updatedAt: snapshotTimestampMs(node.updatedAt),
          ...(node.summary ? { summary: node.summary.slice(0, 2_000) } : {}),
          ...(node.body ? { body: node.body.slice(0, 16_000) } : {}),
          ...(node.status ? { status: node.status } : {}),
        })),
        memories: activeMemories.slice(0, 1_000).map((memory) => ({
          id: memory.id,
          text: memory.text.slice(0, 2_000),
          updatedAt: memory.observedAt || memory.at,
          ...(memory.topic ? { category: memory.topic } : {}),
        })),
      }).then(() => {
        lastFingerprintRef.current = fingerprint;
      }).catch(() => undefined);
    }, 3_000);
    return () => { window.clearTimeout(timer); };
  }, [memories, nodes]);

  return null;
}
