import type { OrchActivityEvent, OrchBridge, OrchEvent } from '@/core/desktop/orchestrationBridge';
import { isTranscriptActivity, projectActivityEvents } from './activityProjection';
import type { StreamBlock } from './streamBlocks';

const MAX_ACTIVITY_EVENTS = 1_000;
export type ActivityBridge = Pick<OrchBridge, 'getActivitySince' | 'onEvent'>;

export interface ActivityReplaySnapshot {
  dispatchId: string;
  blocks: readonly StreamBlock[];
  hasTranscript: boolean;
  afterSequence: number;
  hydrated: boolean;
  error: string | null;
  revision: number;
}

class ActivityEventBuffer {
  private events: OrchActivityEvent[] = [];
  private ids = new Set<string>();
  private pendingSequences = new Set<number>();
  private contiguousSequence = 0;
  private transcript = false;
  private readonly dispatchId: string;

  constructor(dispatchId: string) {
    this.dispatchId = dispatchId;
  }

  get afterSequence(): number {
    return this.contiguousSequence;
  }

  get hasTranscript(): boolean {
    return this.transcript;
  }

  get blocks(): readonly StreamBlock[] {
    return projectActivityEvents(this.events);
  }

  append(incoming: readonly OrchActivityEvent[]): boolean {
    let changed = false;
    const ordered = [...incoming].sort(
      (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
    );
    for (const event of ordered) {
      if (
        event.dispatchId !== this.dispatchId ||
        event.sequence <= this.contiguousSequence ||
        this.pendingSequences.has(event.sequence) ||
        this.ids.has(event.id)
      ) {
        continue;
      }
      this.events.push(event);
      this.ids.add(event.id);
      this.pendingSequences.add(event.sequence);
      this.transcript ||= isTranscriptActivity(event);
      changed = true;
    }
    if (!changed) return false;

    while (this.pendingSequences.delete(this.contiguousSequence + 1)) {
      this.contiguousSequence += 1;
    }
    this.events.sort((a, b) => a.sequence - b.sequence);
    if (this.events.length > MAX_ACTIVITY_EVENTS) {
      this.events.splice(0, this.events.length - MAX_ACTIVITY_EVENTS);
    }
    this.ids = new Set(this.events.map((event) => event.id));
    this.pendingSequences = new Set(
      this.events
        .map((event) => event.sequence)
        .filter((sequence) => sequence > this.contiguousSequence),
    );
    return true;
  }
}

export class ActivityReplayController {
  private readonly buffer: ActivityEventBuffer;
  private readonly dispatchId: string;
  private readonly bridge: ActivityBridge;
  private readonly onChange: (snapshot: ActivityReplaySnapshot) => void;
  private unsubscribe: (() => void) | null = null;
  private inFlight: Promise<void> | null = null;
  private catchUpQueued = false;
  private stopped = false;
  private hydrated = false;
  private replayError: string | null = null;
  private subscriptionError: string | null = null;
  private revision = 0;

  constructor(
    dispatchId: string,
    bridge: ActivityBridge,
    onChange: (snapshot: ActivityReplaySnapshot) => void,
  ) {
    this.dispatchId = dispatchId;
    this.bridge = bridge;
    this.onChange = onChange;
    this.buffer = new ActivityEventBuffer(dispatchId);
  }

  start(): void {
    if (this.stopped) throw new Error('Cannot restart a stopped activity replay controller.');
    try {
      this.unsubscribe = this.bridge.onEvent(this.handleEvent);
      this.onChange(this.snapshot());
    } catch (error) {
      this.subscriptionError = errorMessage(error);
      this.onChange(this.snapshot());
    }
    void this.catchUp();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  catchUp(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.catchUpQueued = true;
    if (!this.inFlight) {
      this.inFlight = this.drainCatchUps().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  private readonly handleEvent = (event: OrchEvent): void => {
    if (
      this.stopped ||
      event.kind !== 'activity-event' ||
      event.event.dispatchId !== this.dispatchId
    ) {
      return;
    }
    const changed = this.buffer.append([event.event]);
    if (changed) this.onChange(this.snapshot());
    if (this.replayError || event.event.sequence > this.buffer.afterSequence) {
      void this.catchUp();
    }
  };

  private async drainCatchUps(): Promise<void> {
    while (this.catchUpQueued && !this.stopped) {
      this.catchUpQueued = false;
      await this.reconcile();
    }
  }

  private async reconcile(): Promise<void> {
    const afterSequence = this.buffer.afterSequence;
    try {
      const events = await this.bridge.getActivitySince(this.dispatchId, afterSequence);
      if (this.stopped) return;
      this.buffer.append(events);
      this.hydrated = true;
      this.replayError = null;
      this.onChange(this.snapshot());
    } catch (error) {
      if (this.stopped) return;
      this.hydrated = true;
      this.replayError = `Activity replay failed: ${errorMessage(error)}`;
      this.onChange(this.snapshot());
    }
  }

  private snapshot(): ActivityReplaySnapshot {
    this.revision += 1;
    return {
      dispatchId: this.dispatchId,
      blocks: this.buffer.blocks,
      hasTranscript: this.buffer.hasTranscript,
      afterSequence: this.buffer.afterSequence,
      hydrated: this.hydrated,
      error: this.subscriptionError ?? this.replayError,
      revision: this.revision,
    };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
