import { orchestrationBridge, type OrchBridge } from '@/core/desktop/orchestrationBridge';

export interface OrchCheckpointDiff {
  repoPath: string;
  fromSha: string;
  toSha: string | null;
  diff: string;
  stat: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  truncated: boolean;
}

export function checkpointDiffRange(diff: Pick<OrchCheckpointDiff, 'fromSha' | 'toSha'>): string {
  return `${diff.fromSha.slice(0, 7)} → ${diff.toSha ? diff.toSha.slice(0, 7) : 'working tree'}`;
}

interface CheckpointDiffBridge {
  getCheckpointDiff: (checkpointId: string) => Promise<OrchCheckpointDiff>;
}

export function getCheckpointDiff(checkpointId: string): Promise<OrchCheckpointDiff> {
  const bridge = orchestrationBridge() as OrchBridge & CheckpointDiffBridge;
  return bridge.getCheckpointDiff(checkpointId);
}
