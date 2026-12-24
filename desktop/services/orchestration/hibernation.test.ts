import { describe, expect, it, vi } from 'vitest';
import { HibernationManager, type HibernatableResource } from './hibernation.js';

function resource(overrides?: Partial<HibernatableResource>): HibernatableResource {
  return {
    id: 'preview:tab-a',
    kind: 'preview',
    label: 'Preview A',
    hibernate: vi.fn(),
    ...overrides,
  };
}

describe('HibernationManager', () => {
  it('releases inactive resources after the tab idle timeout', async () => {
    let now = 1_000;
    const hibernate = vi.fn();
    const manager = new HibernationManager({
      now: () => now,
      sweepIntervalMs: 0,
    });
    manager.registerResource(resource({ hibernate }));
    manager.setActiveResourceIds(['other-tab']);

    now += 14 * 60_000;
    expect(await manager.sweep()).toEqual([]);
    now += 60_000;
    expect(await manager.sweep()).toEqual(['preview:tab-a']);
    expect(hibernate).toHaveBeenCalledOnce();
    expect(manager.getStatus().hibernatedCount).toBe(1);
    manager.dispose();
  });

  it('hibernates after the hidden-window timeout, including the current tab', async () => {
    let now = 0;
    const manager = new HibernationManager({ now: () => now, sweepIntervalMs: 0 });
    manager.registerResource(resource());
    manager.setActiveResourceIds(['preview:tab-a']);
    manager.setWindowHidden(true);

    now = 3 * 60_000;
    expect(await manager.sweep()).toEqual(['preview:tab-a']);
    expect(manager.getStatus().windowHidden).toBe(true);
    manager.dispose();
  });

  it('exempts active orchestration runs and busy foreground commands', async () => {
    let now = 0;
    const agentHibernate = vi.fn();
    const shellHibernate = vi.fn();
    const manager = new HibernationManager({ now: () => now, sweepIntervalMs: 0 });
    manager.registerResource(resource({ id: 'pty:agent', kind: 'pty', hibernate: agentHibernate }));
    manager.registerResource(resource({
      id: 'pty:shell',
      kind: 'pty',
      hibernate: shellHibernate,
      isBusy: () => true,
      exemptWhileRunsActive: false,
    }));
    manager.setActiveRunCount(1);

    now = 20 * 60_000;
    expect(await manager.sweep()).toEqual([]);
    expect(agentHibernate).not.toHaveBeenCalled();
    expect(shellHibernate).not.toHaveBeenCalled();

    manager.setActiveRunCount(0);
    expect(await manager.sweep()).toEqual(['pty:agent']);
    expect(agentHibernate).toHaveBeenCalledOnce();
    expect(shellHibernate).not.toHaveBeenCalled();
    manager.dispose();
  });

  it('preserves asynchronous snapshots and restores them through the wake hook', async () => {
    let now = 0;
    const wake = vi.fn();
    const saved = { url: 'http://localhost:5173/', scrollY: 420 };
    const manager = new HibernationManager({ now: () => now, sweepIntervalMs: 0 });
    manager.registerResource(resource({
      snapshotState: () => Promise.resolve(saved),
      wake,
    }));
    now = 16 * 60_000;
    await manager.sweep();

    expect(manager.getSavedState('preview:tab-a')).toEqual(saved);
    expect(manager.isHibernated('preview:tab-a')).toBe(true);
    expect(await manager.wakeResource('preview:tab-a')).toEqual(saved);
    expect(wake).toHaveBeenCalledWith(saved);
    expect(manager.isHibernated('preview:tab-a')).toBe(false);
    expect(manager.getStatus().resources[0]?.idleMs).toBe(0);
    manager.dispose();
  });

  it('prevents overlapping sweeps from releasing the same resource twice', async () => {
    let release = (): void => { throw new Error('Release callback was not initialized.'); };
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const hibernate = vi.fn(() => pending);
    const manager = new HibernationManager({
      now: () => 20 * 60_000,
      sweepIntervalMs: 0,
      tabIdleThresholdMs: 0,
    });
    manager.registerResource(resource({ hibernate }));

    const first = manager.sweep();
    const second = manager.sweep();
    release();
    expect(await first).toEqual(['preview:tab-a']);
    expect(await second).toEqual([]);
    expect(hibernate).toHaveBeenCalledOnce();
    manager.dispose();
  });

  it('manually hibernates only idle resources and exposes main/renderer RSS', async () => {
    const manager = new HibernationManager({
      sweepIntervalMs: 0,
      readMemoryUsage: () => ({
        rssBytes: 100,
        rendererRssBytes: 80,
        heapUsedBytes: 40,
        heapTotalBytes: 60,
      }),
    });
    manager.registerResource(resource({ id: 'watcher:a', kind: 'watcher' }));
    manager.registerResource(resource({ id: 'lsp:a', kind: 'lsp', isBusy: () => true }));

    expect(await manager.hibernateAllIdle()).toEqual(['watcher:a']);
    expect(manager.getStatus().memoryUsage).toEqual({
      rssBytes: 100,
      rendererRssBytes: 80,
      heapUsedBytes: 40,
      heapTotalBytes: 60,
    });
    manager.dispose();
  });
});
