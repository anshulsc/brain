import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OrchCheckpoint } from '@/core/desktop/orchestrationBridge';
import { UserTurnBubble } from './ChatMessageParts';
import { checkpointDiffRange, type OrchCheckpointDiff } from './checkpointDiff';
import { CheckpointDiffView } from './CheckpointDiffView';

const checkpoint: OrchCheckpoint = {
  id: 'ckpt_turn_1',
  runId: 'run_1',
  taskId: 'task_1',
  dispatchId: 'dispatch_1',
  turnIndex: 0,
  label: 'Before turn 1',
  worktreePath: '/workspace',
  refName: 'refs/brain-checkpoints/run_1/ckpt_turn_1',
  commitSha: '0123456789abcdef',
  headSha: 'fedcba9876543210',
  fileCount: 2,
  restoredAt: null,
  createdAt: 1,
};

const result: OrchCheckpointDiff = {
  repoPath: '/workspace',
  fromSha: checkpoint.commitSha,
  toSha: null,
  diff: [
    'diff --git a/app.ts b/app.ts',
    '--- a/app.ts',
    '+++ b/app.ts',
    '@@ -1 +1 @@',
    '-export const value = 1;',
    '+export const value = 2;',
  ].join('\n'),
  stat: ' app.ts | 2 +-',
  filesChanged: 1,
  insertions: 1,
  deletions: 1,
  truncated: false,
};

describe('Checkpoint turn diff', () => {
  it('places View Turn Diff beside Restore on a checkpointed user turn', () => {
    const html = renderToStaticMarkup(createElement(UserTurnBubble, {
      text: 'Implement the feature',
      checkpoint,
      onRestoreCheckpoint: () => undefined,
    }));
    expect(html).toContain('View Turn Diff');
    expect(html).toContain('Restore checkpoint');
    expect(html.indexOf('View Turn Diff')).toBeLessThan(html.indexOf('Restore checkpoint'));
  });

  it('offers the turn diff even when restoration is unavailable', () => {
    const html = renderToStaticMarkup(createElement(UserTurnBubble, {
      text: 'Read-only turn',
      checkpoint,
    }));
    expect(html).toContain('View Turn Diff');
    expect(html).not.toContain('Restore checkpoint');
  });

  it('renders the exact changed lines and working-tree range', () => {
    expect(checkpointDiffRange(result)).toBe('0123456 → working tree');
    const html = renderToStaticMarkup(createElement(CheckpointDiffView, { result }));
    expect(html).toContain('app.ts');
    expect(html).toContain('-export const value = 1;');
    expect(html).toContain('+export const value = 2;');
  });
});
