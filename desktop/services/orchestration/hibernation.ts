export type HibernatableKind = 'preview' | 'pty' | 'lsp' | 'watcher';

export interface HibernatableResource {
  id: string;
  kind: HibernatableKind;
  label: string;
  /** Return true when the resource has an active foreground command or agent turn and must not hibernate. */
  isBusy?: () => boolean;
  /** Exempt this resource while any orchestration run is active (default true). */
  exemptWhileRunsActive?: boolean;
  /** Snapshot lightweight state (e.g. Preview URL + scrollY) before hibernation. */
  snapshotState?: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Release underlying heavy process / WebContentsView / watcher. */
  hibernate: () => Promise<void> | void;
  /** Restore resource on demand when clicked/focused again. */
  wake?: (savedState: Record<string, unknown> | null) => Promise<void> | void;
}

export interface HibernatedResourceStatus {
  id: string;
  kind: HibernatableKind;
  label: string;
  hibernated: boolean;
  hibernatedAt: number | null;
  lastActiveAt: number;
  idleMs: number;
  busy: boolean;
  savedState: Record<string, unknown> | null;
}

export interface HibernationStatusSnapshot {
  windowHidden: boolean;
  hiddenForMs: number;
  activeRunCount: number;
  hibernatedCount: number;
  resources: HibernatedResourceStatus[];
  memoryUsage: {
    rssBytes: number;
    rendererRssBytes: number | null;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
}

export interface HibernationMemoryUsage {
  rssBytes: number;
  rendererRssBytes: number | null;
  heapUsedBytes: number;
  heapTotalBytes: number;
}

export interface HibernationManagerOptions {
  /** Idle threshold after main window is hidden/minimized. Default 3 minutes. */
  windowHiddenThresholdMs?: number;
  /** Idle threshold for inactive tabs/resources while window is visible. Default 15 minutes. */
  tabIdleThresholdMs?: number;
  /** Periodic sweep cadence. Default 30 seconds. Set 0 to disable background timer. */
  sweepIntervalMs?: number;
  /** Injectable clock for deterministic testing. */
  now?: () => number;
  /** Supply renderer RSS alongside main-process memory for the Inspector HUD. */
  readMemoryUsage?: () => HibernationMemoryUsage;
  /** Optional listener invoked whenever any resource hibernates or wakes. */
  onChange?: (event: { kind: 'hibernated' | 'woken'; resourceId: string; reason: string }) => void;
}

export const DEFAULT_WINDOW_HIDDEN_THRESHOLD_MS = 3 * 60_000;
export const DEFAULT_TAB_IDLE_THRESHOLD_MS = 15 * 60_000;
export const DEFAULT_SWEEP_INTERVAL_MS = 30_000;

interface ManagedEntry {
  resource: HibernatableResource;
  lastActiveAt: number;
  hibernated: boolean;
  hibernatedAt: number | null;
  savedState: Record<string, unknown> | null;
  transition: 'hibernating' | 'waking' | null;
}

/**
 * Automatic resource hibernation controller suspending idle Preview views, idle PTYs,
 * LSP sidecars, and watchers when the window is hidden (> 3 min) or tabs sit inactive (> 15 min),
 * while strictly exempting active agent runs and busy foreground commands.
 */
export class HibernationManager {
  private readonly entries = new Map<string, ManagedEntry>();
  private readonly activeResourceIds = new Set<string>();
  private readonly windowHiddenThresholdMs: number;
  private readonly tabIdleThresholdMs: number;
  private readonly now: () => number;
  private readonly onChange: HibernationManagerOptions['onChange'];
  private readonly readMemoryUsage: () => HibernationMemoryUsage;
  private windowHidden = false;
  private hiddenSince: number | null = null;
  private activeRunCount = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options?: HibernationManagerOptions) {
    this.windowHiddenThresholdMs =
      options?.windowHiddenThresholdMs ?? DEFAULT_WINDOW_HIDDEN_THRESHOLD_MS;
    this.tabIdleThresholdMs = options?.tabIdleThresholdMs ?? DEFAULT_TAB_IDLE_THRESHOLD_MS;
    this.now = options?.now ?? (() => Date.now());
    this.onChange = options?.onChange;
    this.readMemoryUsage = options?.readMemoryUsage ?? (() => {
      const mem = process.memoryUsage();
      return {
        rssBytes: mem.rss,
        rendererRssBytes: null,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      };
    });

    const intervalMs = options?.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
    if (intervalMs > 0) {
      this.timer = setInterval(() => {
        void this.sweep();
      }, intervalMs);
      this.timer.unref();
    }
  }

  registerResource(resource: HibernatableResource): void {
    if (this.disposed) return;
    this.entries.set(resource.id, {
      resource,
      lastActiveAt: this.now(),
      hibernated: false,
      hibernatedAt: null,
      savedState: null,
      transition: null,
    });
  }

  unregisterResource(id: string): void {
    this.entries.delete(id);
    this.activeResourceIds.delete(id);
  }

  setActiveResourceIds(ids: Iterable<string>): void {
    this.activeResourceIds.clear();
    const ts = this.now();
    for (const id of ids) {
      this.activeResourceIds.add(id);
      const entry = this.entries.get(id);
      if (entry) entry.lastActiveAt = ts;
    }
  }

  setWindowHidden(hidden: boolean): void {
    if (hidden === this.windowHidden) return;
    this.windowHidden = hidden;
    if (hidden) {
      this.hiddenSince = this.now();
    } else {
      this.hiddenSince = null;
      const ts = this.now();
      for (const id of this.activeResourceIds) {
        const entry = this.entries.get(id);
        if (entry) entry.lastActiveAt = ts;
      }
    }
  }

  setActiveRunCount(count: number): void {
    this.activeRunCount = Math.max(0, Math.floor(count));
  }

  touchResource(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.lastActiveAt = this.now();
  }

  isHibernated(id: string): boolean {
    return this.entries.get(id)?.hibernated ?? false;
  }

  getSavedState(id: string): Record<string, unknown> | null {
    return this.entries.get(id)?.savedState ?? null;
  }

  private isEntryExempt(entry: ManagedEntry): boolean {
    if (entry.resource.isBusy?.() === true) return true;
    const exemptOnRuns = entry.resource.exemptWhileRunsActive !== false;
    if (exemptOnRuns && this.activeRunCount > 0) return true;
    return false;
  }

  private async hibernateEntry(entry: ManagedEntry, reason: string): Promise<boolean> {
    if (entry.hibernated || entry.transition || this.isEntryExempt(entry)) return false;
    entry.transition = 'hibernating';
    try {
      const snapshot = (await entry.resource.snapshotState?.()) ?? null;
      await entry.resource.hibernate();
      entry.hibernated = true;
      entry.hibernatedAt = this.now();
      entry.savedState = snapshot;
      this.onChange?.({ kind: 'hibernated', resourceId: entry.resource.id, reason });
      return true;
    } catch {
      return false;
    } finally {
      entry.transition = null;
    }
  }

  /** Evaluates window-hidden (> 3 min) and tab-idle (> 15 min) thresholds across all resources. */
  async sweep(): Promise<string[]> {
    if (this.disposed) return [];
    const current = this.now();
    const windowTimedOut =
      this.windowHidden &&
      this.hiddenSince !== null &&
      current - this.hiddenSince >= this.windowHiddenThresholdMs;

    const hibernatedIds: string[] = [];
    for (const entry of this.entries.values()) {
      if (entry.hibernated) continue;
      if (this.isEntryExempt(entry)) continue;

      const isActiveTab = this.activeResourceIds.has(entry.resource.id);
      const tabTimedOut = !isActiveTab && current - entry.lastActiveAt >= this.tabIdleThresholdMs;
      if (!windowTimedOut && !tabTimedOut) continue;

      const reason = windowTimedOut ? 'window-hidden' : 'tab-idle';
      const didHibernate = await this.hibernateEntry(entry, reason);
      if (didHibernate) hibernatedIds.push(entry.resource.id);
    }
    return hibernatedIds;
  }

  /** Manually hibernates all currently idle, non-exempt resources (e.g. Inspector button). */
  async hibernateAllIdle(): Promise<string[]> {
    if (this.disposed) return [];
    const hibernatedIds: string[] = [];
    for (const entry of this.entries.values()) {
      if (entry.hibernated) continue;
      if (await this.hibernateEntry(entry, 'manual')) {
        hibernatedIds.push(entry.resource.id);
      }
    }
    return hibernatedIds;
  }

  /** Wakes a hibernated resource and returns any preserved snapshot state. */
  async wakeResource(id: string): Promise<Record<string, unknown> | null> {
    const entry = this.entries.get(id);
    if (!entry || entry.transition) return null;
    entry.lastActiveAt = this.now();
    if (!entry.hibernated) return entry.savedState;

    entry.transition = 'waking';
    try {
      const saved = entry.savedState;
      await entry.resource.wake?.(saved);
      entry.hibernated = false;
      entry.hibernatedAt = null;
      this.onChange?.({ kind: 'woken', resourceId: id, reason: 'wake' });
      return saved;
    } finally {
      entry.transition = null;
    }
  }

  getStatus(): HibernationStatusSnapshot {
    const current = this.now();
    const mem = this.readMemoryUsage();
    const resources: HibernatedResourceStatus[] = [];
    let hibernatedCount = 0;

    for (const entry of this.entries.values()) {
      if (entry.hibernated) hibernatedCount += 1;
      resources.push({
        id: entry.resource.id,
        kind: entry.resource.kind,
        label: entry.resource.label,
        hibernated: entry.hibernated,
        hibernatedAt: entry.hibernatedAt,
        lastActiveAt: entry.lastActiveAt,
        idleMs: Math.max(0, current - entry.lastActiveAt),
        busy: entry.resource.isBusy?.() === true,
        savedState: entry.savedState,
      });
    }

    return {
      windowHidden: this.windowHidden,
      hiddenForMs:
        this.windowHidden && this.hiddenSince !== null
          ? Math.max(0, current - this.hiddenSince)
          : 0,
      activeRunCount: this.activeRunCount,
      hibernatedCount,
      resources,
      memoryUsage: {
        rssBytes: mem.rssBytes,
        rendererRssBytes: mem.rendererRssBytes,
        heapUsedBytes: mem.heapUsedBytes,
        heapTotalBytes: mem.heapTotalBytes,
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.entries.clear();
    this.activeResourceIds.clear();
  }
}
