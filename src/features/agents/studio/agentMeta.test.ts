import { describe, expect, it } from 'vitest';

import type { OrchRun } from '@/core/desktop/orchestrationBridge';
import {
  formatRelativeTime,
  groupRunsByRepo,
  parseDiffSummary,
  repoBasename,
  statusDotClass,
  statusLabel,
} from './agentMeta';

function makeRun(id: string, repoPath: string | null, objective = 'Test run'): OrchRun {
  return {
    id,
    objective,
    repoPath,
    status: 'active',
    createdAt: 1_000,
    updatedAt: 2_000,
  };
}

describe('agentMeta helpers', () => {
  it('groups runs by repoPath preserving insertion order', () => {
    const groups = groupRunsByRepo([
      makeRun('r1', '/Users/me/proj-a', 'Fix auth'),
      makeRun('r2', null, 'Research docs'),
      makeRun('r3', '/Users/me/proj-a', 'Add tests'),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.label).toBe('proj-a');
    expect(groups[0]?.runs.map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(groups[1]?.label).toBe('General');
    expect(groups[1]?.runs.map((r) => r.id)).toEqual(['r2']);
  });

  it('parses unified diff additions, deletions, and git status entries', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,3 @@',
      ' unchanged',
      '-old line',
      '+new line 1',
      '+new line 2',
    ].join('\n');
    const status = ' M src/a.ts\n?? src/new.ts\n D src/old.ts\n';
    const summary = parseDiffSummary(diff, status);
    expect(summary.added).toBe(2);
    expect(summary.removed).toBe(1);
    expect(summary.files).toEqual([
      { code: 'M', path: 'src/a.ts' },
      { code: '??', path: 'src/new.ts' },
      { code: 'D', path: 'src/old.ts' },
    ]);
  });

  it('maps statuses to Brain semantic tokens and concise labels', () => {
    expect(statusDotClass('completed')).toBe('bg-positive');
    expect(statusDotClass('waiting_gate')).toContain('bg-warning');
    expect(statusDotClass('failed')).toBe('bg-negative');
    expect(statusLabel('blocked')).toBe('Needs approval');
    expect(repoBasename('/tmp/work/brain/')).toBe('brain');
    expect(formatRelativeTime(Date.now())).toBe('now');
  });
});
