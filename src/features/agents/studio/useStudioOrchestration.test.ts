import type { OrchRun } from '@/core/desktop/orchestrationBridge';
import { describe, expect, it } from 'vitest';

import { trackRunStatusTransitions } from './useStudioOrchestration';

function run(id: string, status: OrchRun['status']): OrchRun {
  return { id, status } as OrchRun;
}

describe('run status synchronization', () => {
  it('reports only active-to-completed transitions', () => {
    const previous = new Map<string, OrchRun['status']>([
      ['finished', 'active'],
      ['already-finished', 'completed'],
      ['new', 'active'],
    ]);
    const result = trackRunStatusTransitions(previous, [
      run('finished', 'completed'),
      run('already-finished', 'completed'),
      run('new', 'failed'),
    ]);
    expect(result.completedRunIds).toEqual(['finished']);
    expect(result.statuses.get('finished')).toBe('completed');
    expect(result.statuses.get('new')).toBe('failed');
    expect(previous.get('finished')).toBe('active');
  });

  it('drops deleted runs without reporting stale completions', () => {
    const previous = new Map<string, OrchRun['status']>([['deleted', 'active']]);
    const result = trackRunStatusTransitions(previous, [run('current', 'active')]);
    expect(result.completedRunIds).toEqual([]);
    expect(result.statuses.has('deleted')).toBe(false);
    expect(Array.from(result.statuses.keys())).toEqual(['current']);
  });
});
