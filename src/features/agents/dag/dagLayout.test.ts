import { describe, expect, it } from 'vitest';

import type { OrchRunDetail, OrchTask } from '@/core/desktop/orchestrationBridge';
import { computeDagLayout, computeRunProgress } from './dagLayout';

function makeTask(id: string, deps: string[] = [], status: OrchTask['status'] = 'pending'): OrchTask {
  return {
    id,
    runId: 'run-1',
    title: `Step ${id}`,
    spec: 'Do work',
    agentId: 'claude',
    model: null,
    effort: 'default',
    mode: 'code',
    permissionMode: 'workspace-write',
    worktreeMode: 'new-branch',
    deps,
    status,
    outcome: status === 'completed' ? 'succeeded' : null,
    summary: null,
    evidence: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe('orchestration DAG layout & progress', () => {
  it('computes topological layers and curved Bézier edges for a diamond DAG', () => {
    const tasks = [
      makeTask('t1', [], 'completed'),
      makeTask('t2', ['t1'], 'dispatched'),
      makeTask('t3', ['t1'], 'pending'),
      makeTask('t4', ['t2', 't3'], 'pending'),
    ];
    const layout = computeDagLayout(tasks);
    expect(layout.nodes).toHaveLength(4);
    expect(layout.edges).toHaveLength(4);
    const byId = new Map(layout.nodes.map((n) => [n.task.id, n]));
    expect(byId.get('t1')?.layer).toBe(0);
    expect(byId.get('t2')?.layer).toBe(1);
    expect(byId.get('t3')?.layer).toBe(1);
    expect(byId.get('t4')?.layer).toBe(2);
    expect(layout.edges.find((e) => e.id === 't1->t2')?.state).toBe('active');
    expect(layout.edges.find((e) => e.id === 't1->t3')?.state).toBe('done');
    expect(layout.edges.find((e) => e.id === 't2->t4')?.state).toBe('idle');
  });

  it('computes run progress percentage and attention/done tones accurately', () => {
    const detail: OrchRunDetail = {
      run: { id: 'r1', objective: 'Ship', repoPath: '/tmp/repo', status: 'active', createdAt: 1000, updatedAt: 2000 },
      tasks: [makeTask('t1', [], 'completed'), makeTask('t2', ['t1'], 'dispatched')],
      dispatches: [],
      gates: [],
      messages: [],
      checkpoints: [],
      queuedPrompts: [],
      convergence: 'active',
    };
    const active = computeRunProgress(detail);
    expect(active.completed).toBe(1);
    expect(active.running).toBe(1);
    expect(active.percent).toBe(68);
    expect(active.tone).toBe('working');

    const withGate: OrchRunDetail = {
      ...detail,
      gates: [
        {
          id: 'g1',
          runId: 'r1',
          taskId: 't2',
          dispatchId: 'd1',
          question: 'Merge PR?',
          options: ['Approve', 'Reject'],
          status: 'pending',
          decision: null,
          createdAt: 1500,
          decidedAt: null,
        },
      ],
    };
    expect(computeRunProgress(withGate).tone).toBe('attention');
  });
});
