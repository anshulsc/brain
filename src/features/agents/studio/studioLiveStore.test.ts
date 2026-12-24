import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStudioLiveStore } from './studioLiveStore';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  useStudioLiveStore.setState({ liveTails: {}, editorCursor: null });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  useStudioLiveStore.setState({ liveTails: {}, editorCursor: null });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('studio live store', () => {
  it('batches live tails and isolates editor cursor updates', () => {
    for (let index = 0; index < 100; index += 1) {
      useStudioLiveStore.getState().setTail('dispatch-1', `chunk-${String(index)}`);
    }
    expect(useStudioLiveStore.getState().liveTails['dispatch-1']).toBeUndefined();
    vi.advanceTimersByTime(80);
    expect(useStudioLiveStore.getState().liveTails['dispatch-1']).toBe('chunk-99');
    expect(useStudioLiveStore.getState().editorCursor).toBeNull();
    useStudioLiveStore.getState().setEditorCursor({ line: 3, col: 7, language: 'ts' });
    expect(useStudioLiveStore.getState().liveTails['dispatch-1']).toBe('chunk-99');
  });

  it('keeps recently updated tails when enforcing the 64-entry cap', () => {
    useStudioLiveStore.getState().setTail('dispatch-0', 'old');
    useStudioLiveStore.getState().setTail('dispatch-1', 'stale');
    vi.advanceTimersByTime(80);
    useStudioLiveStore.getState().setTail('dispatch-0', 'fresh');
    vi.advanceTimersByTime(80);

    for (let index = 2; index <= 64; index += 1) {
      useStudioLiveStore.getState().setTail(`dispatch-${String(index)}`, 'tail');
    }
    vi.advanceTimersByTime(80);

    const tails = useStudioLiveStore.getState().liveTails;
    expect(Object.keys(tails)).toHaveLength(64);
    expect(tails['dispatch-0']).toBe('fresh');
    expect(tails['dispatch-1']).toBeUndefined();
    expect(tails['dispatch-64']).toBe('tail');
  });

  it('caps retained tails and prunes deleted dispatches', () => {
    for (let index = 0; index < 70; index += 1) {
      useStudioLiveStore.getState().setTail(`dispatch-${String(index)}`, 'tail');
    }
    vi.advanceTimersByTime(80);
    expect(Object.keys(useStudioLiveStore.getState().liveTails)).toHaveLength(64);
    useStudioLiveStore.getState().pruneTails(new Set(['dispatch-69']));
    expect(useStudioLiveStore.getState().liveTails).toEqual({ 'dispatch-69': 'tail' });
    useStudioLiveStore.getState().deleteTail('dispatch-69');
    expect(useStudioLiveStore.getState().liveTails).toEqual({});
  });
});
