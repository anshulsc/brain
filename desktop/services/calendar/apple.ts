import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { app } from 'electron';
import { killProcessTree } from '../ai/cli/process.js';
import { calendarError, calendarKey, eventKey, hexColor } from './model.js';
import type {
  CalendarChangeResult,
  CalendarConnection,
  CalendarEvent,
  CalendarMutation,
  CalendarSource,
} from '../../../shared/ipc/calendar.js';

const STARTUP_TIMEOUT_MS = 10_000;
const MAX_INCOMING_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_TAIL_CHARS = 4_096;

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timeout: NodeJS.Timeout;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function appleEvent(value: unknown, source: CalendarSource): CalendarEvent | null {
  const item = object(value);
  const id = string(item.id);
  if (!id) return null;
  const recurringEventId = typeof item.recurringEventId === 'string' && string(item.recurringEventId) ? string(item.recurringEventId) : null;
  const occurrence = recurringEventId ? `:${encodeURIComponent(string(item.start))}` : '';
  return {
    key: `${eventKey('apple', source.id, id)}${occurrence}`,
    id,
    calendarKey: source.key,
    calendarId: source.id,
    provider: 'apple',
    calendarName: source.name,
    title: string(item.title) || '(Untitled event)',
    notes: string(item.notes),
    location: string(item.location),
    start: string(item.start),
    end: string(item.end),
    timeZone: string(item.timeZone) || Intl.DateTimeFormat().resolvedOptions().timeZone,
    allDay: item.allDay === true,
    recurrenceRule: typeof item.recurrenceRule === 'string' ? item.recurrenceRule : null,
    recurringEventId,
    readOnly: source.readOnly || item.readOnly === true,
    externalUrl: typeof item.externalUrl === 'string' ? item.externalUrl : null,
    revision: string(item.revision),
    reminderMinutes: typeof item.reminderMinutes === 'number' ? item.reminderMinutes : null,
  };
}

export class AppleCalendar {
  private readonly resolveHelperPath: () => string;
  private readonly startupTimeoutMs: number;
  private process: ChildProcessWithoutNullStreams | null = null;
  private killChild: (() => void) | null = null;
  private ready: Promise<void> | null = null;
  private signalReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private incoming = '';
  private stderrTail = '';
  private sequence = 0;
  private readonly pending = new Map<string, Pending>();
  onChange: (() => void) | null = null;

  constructor(options?: { helperPath?: () => string; startupTimeoutMs?: number }) {
    this.resolveHelperPath =
      options?.helperPath ??
      (() =>
        app.isPackaged
          ? join(process.resourcesPath, 'BrainCalendarHelper')
          : join(app.getAppPath(), 'native', 'BrainCalendarHelper'));
    this.startupTimeoutMs = options?.startupTimeoutMs ?? STARTUP_TIMEOUT_MS;
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      this.signalReady = resolve;
      this.rejectReady = reject;
      try {
        const proc = spawn(this.resolveHelperPath(), [], {
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
        });
        this.process = proc;
        this.killChild = killProcessTree(proc, 2_000);
        this.stderrTail = '';

        this.readyTimer = setTimeout(() => {
          const kill = this.killChild;
          this.shutdown(new Error('Apple Calendar helper did not become ready in time.'));
          kill?.();
        }, this.startupTimeoutMs);
        this.readyTimer.unref();

        proc.stdout.setEncoding('utf8');
        proc.stderr.setEncoding('utf8');
        proc.stdout.on('data', (chunk: string) => {
          if (this.process !== proc) return;
          this.receive(chunk);
        });
        // Drain stderr continuously into a bounded tail so >64 KB never deadlocks the Swift helper.
        proc.stderr.on('data', (chunk: string) => {
          if (this.process !== proc) return;
          this.stderrTail = `${this.stderrTail}${chunk}`.slice(-MAX_STDERR_TAIL_CHARS);
        });
        proc.stdin.on('error', (error) => {
          if (this.process !== proc) return;
          const kill = this.killChild;
          this.shutdown(error instanceof Error ? error : new Error(String(error)));
          kill?.();
        });
        proc.once('error', (error) => {
          if (this.process !== proc) return;
          this.shutdown(error);
        });
        proc.once('exit', (code) => {
          if (this.process !== proc) return;
          const detail = this.stderrTail.trim();
          const base =
            code === 0
              ? 'Apple Calendar helper stopped.'
              : `Apple Calendar helper exited (${String(code)}).`;
          this.shutdown(new Error(detail ? `${base} ${detail}` : base));
        });
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.shutdown(err);
      }
    });
    return this.ready;
  }

  private receive(chunk: string): void {
    if (this.incoming.length + chunk.length > MAX_INCOMING_BYTES) {
      const kill = this.killChild;
      this.shutdown(new Error('Apple Calendar helper response exceeded 16 MB safety cap.'));
      kill?.();
      return;
    }
    this.incoming += chunk;
    let newline = this.incoming.indexOf('\n');
    while (newline >= 0) {
      const line = this.incoming.slice(0, newline);
      this.incoming = this.incoming.slice(newline + 1);
      newline = this.incoming.indexOf('\n');
      if (!line) continue;
      let message: Record<string, unknown>;
      try {
        message = object(JSON.parse(line) as unknown);
      } catch {
        continue;
      }
      if (message.kind === 'ready') {
        if (this.readyTimer) {
          clearTimeout(this.readyTimer);
          this.readyTimer = null;
        }
        const onReady = this.signalReady;
        this.signalReady = null;
        this.rejectReady = null;
        onReady?.();
        continue;
      }
      if (message.kind === 'changed') {
        this.onChange?.();
        continue;
      }
      const id = string(message.id);
      const waiting = this.pending.get(id);
      if (!waiting) continue;
      this.pending.delete(id);
      clearTimeout(waiting.timeout);
      const error = string(message.error);
      if (error) waiting.reject(new Error(error));
      else waiting.resolve(message);
    }
  }

  private shutdown(error: Error): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    const rejectReady = this.rejectReady;
    this.signalReady = null;
    this.rejectReady = null;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timeout);
      waiting.reject(error);
    }
    this.pending.clear();
    this.ready = null;
    this.process = null;
    this.killChild = null;
    this.incoming = '';
    this.stderrTail = '';
    rejectReady?.(error);
  }

  private async request(action: string, extra: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    await this.start();
    const process = this.process;
    if (!process) throw new Error('Apple Calendar helper is unavailable. Rebuild the Mac app.');
    const id = `calendar-${String(++this.sequence)}`;
    const response = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Apple Calendar did not respond in time.'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
    });
    process.stdin.write(`${JSON.stringify({ id, action, ...extra })}\n`, (error) => {
      if (!error) return;
      const waiting = this.pending.get(id);
      this.pending.delete(id);
      if (waiting) {
        clearTimeout(waiting.timeout);
        waiting.reject(error);
      }
    });
    return response;
  }

  async status(): Promise<CalendarConnection> {
    try {
      const response = await this.request('permission');
      const permission = string(response.permission);
      return permission === 'granted'
        ? { state: 'connected', detail: 'Full access to calendars configured on this Mac.', account: 'Apple Calendar' }
        : { state: 'permission-required', detail: permission === 'not-determined'
          ? 'Allow calendar access to see and edit Apple Calendar events.'
          : 'Calendar access is off. Allow Full Calendar Access in System Settings, then retry.', account: null };
    } catch (error) {
      return { state: 'error', detail: calendarError(error), account: null };
    }
  }

  async requestPermission(): Promise<CalendarConnection> {
    // The answer comes from a person reading a macOS prompt.
    await this.request('request-permission', {}, 180_000).catch(() => undefined);
    return this.status();
  }

  async calendars(): Promise<CalendarSource[]> {
    const status = await this.status();
    if (status.state === 'error') throw new Error(status.detail);
    if (status.state !== 'connected') return [];
    const response = await this.request('calendars');
    const calendars = Array.isArray(response.calendars) ? response.calendars : [];
    return calendars.flatMap((value): CalendarSource[] => {
      const item = object(value);
      const id = string(item.id);
      if (!id) return [];
      return [{
        key: calendarKey('apple', id),
        id,
        provider: 'apple',
        name: string(item.name) || 'Untitled calendar',
        account: string(item.account) || 'Apple Calendar',
        color: hexColor(item.color),
        primary: item.primary === true,
        readOnly: item.readOnly === true,
        visible: true,
      }];
    });
  }

  async events(source: CalendarSource, range: { start: string; end: string }): Promise<CalendarEvent[]> {
    const response = await this.request('events', { calendarId: source.id, ...range });
    const events = Array.isArray(response.events) ? response.events : [];
    return events.flatMap((value) => {
      const event = appleEvent(value, source);
      return event ? [event] : [];
    });
  }

  async apply(mutation: CalendarMutation, calendarName: string): Promise<CalendarChangeResult> {
    const response = await this.request('apply', { mutation });
    if (mutation.kind === 'delete') {
      return { event: null, text: `Deleted “${string(response.deleted) || mutation.event.title}” from Apple Calendar.` };
    }
    const raw = Array.isArray(response.event) ? null : response.event;
    const calendarId = mutation.kind === 'create' ? mutation.draft.calendarId : mutation.event.calendarId;
    const event = appleEvent(raw, {
      key: calendarKey('apple', calendarId), id: calendarId, provider: 'apple', name: calendarName,
      account: 'Apple Calendar', color: null, primary: false, readOnly: false, visible: true,
    });
    if (!event) throw new Error('Apple Calendar changed the event but returned an invalid response. Refresh before retrying.');
    return {
      event,
      text: `${mutation.kind === 'create' ? 'Created' : 'Updated'} “${event.title}” in ${event.calendarName}.`,
    };
  }

  stop(): void {
    const proc = this.process;
    const kill = this.killChild;
    this.shutdown(new Error('Apple Calendar helper stopped.'));
    try { proc?.stdin.end(); } catch { /* ignore */ }
    if (kill) kill();
    else proc?.kill();
  }
}
