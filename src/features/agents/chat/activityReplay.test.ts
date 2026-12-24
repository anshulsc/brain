import { describe, expect, it } from 'vitest';
import type { OrchActivityEvent, OrchEvent } from '@/core/desktop/orchestrationBridge';
import { projectActivityEvents } from './activityProjection';
import {
  ActivityReplayController,
  type ActivityBridge,
  type ActivityReplaySnapshot,
} from './activityReplay';

function textEvent(
  sequence: number,
  delta: string,
  dispatchId = 'dispatch-1',
  turnId = 'turn-1',
): OrchActivityEvent {
  return {
    id: `${dispatchId}-text-${String(sequence)}`,
    runId: 'run-1',
    sessionId: 'session-1',
    dispatchId,
    sequence,
    createdAt: sequence,
    kind: 'assistant_delta',
    payload: { delta, turnId },
  };
}

function toolEvent(
  sequence: number,
  phase: 'start' | 'update' | 'finish',
  output: string | null = null,
): OrchActivityEvent {
  return {
    id: `dispatch-1-tool-${String(sequence)}`,
    runId: 'run-1',
    sessionId: 'session-1',
    dispatchId: 'dispatch-1',
    sequence,
    createdAt: sequence,
    kind: phase === 'start' ? 'tool_start' : phase === 'update' ? 'tool_update' : 'tool_finish',
    payload: {
      toolCallId: 'tool-call-1',
      title: 'Edit file',
      toolKind: 'edit',
      status: phase === 'finish' ? 'completed' : 'in_progress',
      input: '{"path":"src/demo.ts"}',
      output,
      turnId: 'turn-1',
    },
  };
}

function statusEvent(sequence: number): OrchActivityEvent {
  return {
    id: `dispatch-1-status-${String(sequence)}`,
    runId: 'run-1',
    sessionId: 'session-1',
    dispatchId: 'dispatch-1',
    sequence,
    createdAt: sequence,
    kind: 'status',
    payload: { status: 'running', outcome: null, detail: null },
  };
}

function unknownEvent(sequence: number): OrchActivityEvent {
  return {
    id: `dispatch-1-unknown-${String(sequence)}`,
    runId: 'run-1',
    sessionId: 'session-1',
    dispatchId: 'dispatch-1',
    sequence,
    createdAt: sequence,
    kind: 'outcome_unknown',
    payload: {
      reason: 'unfinished_tool',
      detail: 'The tool result was not proven.',
      toolCallId: 'tool-call-1',
      turnId: 'turn-1',
    },
  };
}

class FakeActivityBridge implements ActivityBridge {
  events: OrchActivityEvent[] = [];
  calls: Array<{ dispatchId: string; afterSequence: number }> = [];
  listener: ((event: OrchEvent) => void) | null = null;
  customFetch:
    ((dispatchId: string, afterSequence: number) => Promise<OrchActivityEvent[]>) | null = null;
  unsubscribes = 0;

  getActivitySince(dispatchId: string, afterSequence = 0): Promise<OrchActivityEvent[]> {
    this.calls.push({ dispatchId, afterSequence });
    if (this.customFetch) return this.customFetch(dispatchId, afterSequence);
    return Promise.resolve(
      this.events
        .filter((event) => event.dispatchId === dispatchId && event.sequence > afterSequence)
        .sort((a, b) => a.sequence - b.sequence),
    );
  }

  onEvent(listener: (event: OrchEvent) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = null;
      this.unsubscribes += 1;
    };
  }

  emit(event: OrchActivityEvent): void {
    this.listener?.({ kind: 'activity-event', event });
  }
}

function recordSnapshots(
  dispatchId: string,
  bridge: ActivityBridge,
): { controller: ActivityReplayController; snapshots: ActivityReplaySnapshot[] } {
  const snapshots: ActivityReplaySnapshot[] = [];
  const controller = new ActivityReplayController(dispatchId, bridge, (snapshot) => {
    snapshots.push(snapshot);
  });
  return { controller, snapshots };
}

function latest(snapshots: readonly ActivityReplaySnapshot[]): ActivityReplaySnapshot {
  const snapshot = snapshots.at(-1);
  if (!snapshot) throw new Error('Expected an activity snapshot.');
  return snapshot;
}

describe('normalized agent activity projection and replay', () => {
  it('projects ordered text and tool lifecycle events through stream blocks', () => {
    const events = [
      textEvent(2, ' world'),
      toolEvent(4, 'update', 'Working'),
      unknownEvent(6),
      toolEvent(3, 'start'),
      textEvent(1, 'Hello'),
      toolEvent(5, 'finish', 'Saved'),
    ];
    const blocks = projectActivityEvents(events);
    expect(blocks.map((block) => block.kind)).toEqual(['assistant', 'tools', 'error']);
    expect(blocks[0]).toMatchObject({ text: 'Hello world' });
    expect(blocks[1]).toMatchObject({
      steps: [{ target: 'src/demo.ts', output: 'Saved', running: false, isError: false }],
    });
    expect(blocks[2]).toMatchObject({ title: 'Action outcome unknown' });
  });

  it('projects only the latest turn because earlier replies use persisted messages', () => {
    const followUp: OrchActivityEvent = {
      id: 'dispatch-1-user-2',
      runId: 'run-1',
      sessionId: 'session-1',
      dispatchId: 'dispatch-1',
      sequence: 2,
      createdAt: 2,
      kind: 'user_delta',
      payload: { delta: 'Follow-up instruction', turnId: 'turn-2' },
    };
    const blocks = projectActivityEvents([
      textEvent(1, 'Earlier reply', 'dispatch-1', 'turn-1'),
      followUp,
      textEvent(3, 'Latest reply', 'dispatch-1', 'turn-2'),
    ]);
    expect(blocks).toEqual([expect.objectContaining({ kind: 'assistant', text: 'Latest reply' })]);
  });

  it('hydrates out-of-order replay and deduplicates replayed live events', async () => {
    const bridge = new FakeActivityBridge();
    bridge.events = [textEvent(2, ' world'), textEvent(1, 'Hello')];
    const { controller, snapshots } = recordSnapshots('dispatch-1', bridge);
    try {
      controller.start();
      await controller.catchUp();
      expect(latest(snapshots).blocks).toEqual([
        expect.objectContaining({ kind: 'assistant', text: 'Hello world' }),
      ]);
      expect(latest(snapshots).afterSequence).toBe(2);
      const revision = latest(snapshots).revision;
      bridge.emit(textEvent(2, ' world'));
      expect(latest(snapshots).revision).toBe(revision);
      expect(latest(snapshots).blocks).toHaveLength(1);
      expect(bridge.calls.map((call) => call.afterSequence)).toEqual([0, 2]);
    } finally {
      controller.stop();
    }
  });

  it('merges an early live update into replay and catches up after a sequence gap', async () => {
    const bridge = new FakeActivityBridge();
    bridge.events = [textEvent(1, 'Hello')];
    const { controller, snapshots } = recordSnapshots('dispatch-1', bridge);
    try {
      controller.start();
      await controller.catchUp();
      bridge.emit(textEvent(2, ' live'));
      expect(latest(snapshots).blocks[0]).toMatchObject({ text: 'Hello live' });
      bridge.events.push(textEvent(2, ' live'));

      bridge.emit(textEvent(4, ' caught up'));
      await controller.catchUp();
      expect(bridge.calls.some((call) => call.afterSequence === 2)).toBe(true);
      bridge.events.push(textEvent(3, ' gap'), textEvent(4, ' caught up'));
      await controller.catchUp();
      expect(latest(snapshots).afterSequence).toBe(4);
      expect(latest(snapshots).blocks[0]).toMatchObject({ text: 'Hello live gap caught up' });
    } finally {
      controller.stop();
    }
  });

  it('ignores late promises and unsubscribes when switching dispatches', async () => {
    const bridge = new FakeActivityBridge();
    let finishFirst!: ((events: OrchActivityEvent[]) => void) | null;
    bridge.customFetch = (dispatchId) => {
      if (dispatchId === 'dispatch-2')
        return Promise.resolve([textEvent(1, 'Second', 'dispatch-2')]);
      return new Promise((resolvePromise) => {
        finishFirst = resolvePromise;
      });
    };
    const first = recordSnapshots('dispatch-1', bridge);
    first.controller.start();
    first.controller.stop();

    const second = recordSnapshots('dispatch-2', bridge);
    try {
      second.controller.start();
      await second.controller.catchUp();
      expect(latest(second.snapshots).blocks[0]).toMatchObject({ text: 'Second' });
      finishFirst?.([textEvent(1, 'Wrong dispatch')]);
      await Promise.resolve();
      expect(latest(second.snapshots).blocks[0]).toMatchObject({ text: 'Second' });
      expect(
        second.snapshots.some((snapshot) =>
          snapshot.blocks.some(
            (block) => block.kind === 'assistant' && block.text.includes('Wrong dispatch'),
          ),
        ),
      ).toBe(false);
      expect(bridge.unsubscribes).toBe(1);
    } finally {
      second.controller.stop();
    }
    expect(bridge.unsubscribes).toBe(2);
  });

  it('keeps the tail fallback eligible for legacy runs with no normalized events', async () => {
    const bridge = new FakeActivityBridge();
    bridge.events = [statusEvent(1)];
    const { controller, snapshots } = recordSnapshots('dispatch-1', bridge);
    try {
      controller.start();
      await controller.catchUp();
      expect(latest(snapshots).hasTranscript).toBe(false);
      expect(latest(snapshots).blocks).toEqual([]);
      expect(latest(snapshots).error).toBeNull();
    } finally {
      controller.stop();
    }
  });

  it('bounds retained activity without moving the replay cursor backwards', async () => {
    const bridge = new FakeActivityBridge();
    bridge.events = Array.from({ length: 1_005 }, (_, index) => unknownEvent(index + 1));
    const { controller, snapshots } = recordSnapshots('dispatch-1', bridge);
    try {
      controller.start();
      await controller.catchUp();
      expect(latest(snapshots).blocks).toHaveLength(1_000);
      expect(latest(snapshots).afterSequence).toBe(1_005);
    } finally {
      controller.stop();
    }
  });

  it('surfaces replay failures and recovers on a later catch-up', async () => {
    const bridge = new FakeActivityBridge();
    let fail = true;
    bridge.customFetch = () =>
      fail
        ? Promise.reject(new Error('IPC unavailable'))
        : Promise.resolve([textEvent(1, 'Recovered')]);
    const { controller, snapshots } = recordSnapshots('dispatch-1', bridge);
    try {
      controller.start();
      await controller.catchUp();
      expect(latest(snapshots).error).toContain('Activity replay failed: IPC unavailable');
      expect(latest(snapshots).hasTranscript).toBe(false);
      fail = false;
      bridge.events = [textEvent(1, 'Recovered')];
      await controller.catchUp();
      expect(latest(snapshots).error).toBeNull();
      expect(latest(snapshots).hasTranscript).toBe(true);
      expect(latest(snapshots).blocks[0]).toMatchObject({ text: 'Recovered' });
    } finally {
      controller.stop();
    }
  });
});
