import { describe, expect, it, vi } from 'vitest';

import { shareListener, type ListenerState } from '@/core/data/queries/sharedListener';

function observer() {
  return vi.fn<(state: ListenerState) => void>();
}

describe('shareListener', () => {
  it('shares one subscription and replays the latest state to late observers', () => {
    const owner = {};
    const stop = vi.fn();
    const start = vi.fn(() => stop);
    const first = observer();
    const second = observer();
    let notify: ((state: ListenerState) => void) | undefined;

    const leaveFirst = shareListener(
      owner,
      'nodes',
      (next) => {
        notify = next;
        return start();
      },
      first,
    );
    notify?.({ error: null });
    const leaveSecond = shareListener(owner, 'nodes', start, second);

    expect(start).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledWith({ error: null });

    leaveFirst();
    expect(stop).not.toHaveBeenCalled();
    notify?.({ error: new Error('offline') });
    expect(second).toHaveBeenLastCalledWith({ error: new Error('offline') });

    leaveSecond();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('starts a fresh subscription after the final observer leaves', () => {
    const owner = {};
    const start = vi.fn(() => vi.fn());
    const first = observer();
    shareListener(owner, 'nodes', start, first)();
    shareListener(owner, 'nodes', start, observer())();

    expect(start).toHaveBeenCalledTimes(2);
  });

  it('cleans the registry when starting a subscription throws', () => {
    const owner = {};
    const failure = new Error('start failed');
    const start = vi
      .fn<() => () => void>()
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockReturnValue(vi.fn());

    expect(() => shareListener(owner, 'nodes', start, observer())).toThrow(failure);
    const stop = shareListener(owner, 'nodes', start, observer());

    expect(start).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps owners and keys independent', () => {
    const firstOwner = {};
    const secondOwner = {};
    const start = vi.fn(() => vi.fn());
    const leaveFirst = shareListener(firstOwner, 'nodes', start, observer());
    const leaveSecond = shareListener(firstOwner, 'edges', start, observer());
    const leaveThird = shareListener(secondOwner, 'nodes', start, observer());

    leaveFirst();
    leaveSecond();
    leaveThird();
    expect(start).toHaveBeenCalledTimes(3);
    for (const result of start.mock.results) expect(result.value).toHaveBeenCalledOnce();
  });
});
