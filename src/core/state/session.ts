/**
 * The session timer (memory/reports/delivery-history.md Phase 6).
 *
 * One property matters more than every feature: **it must survive the tab
 * closing.** A timer held in React state loses two hours to a refresh, and a
 * tool that loses your work once is a tool you stop trusting. So the only
 * thing stored is the wall-clock instant the session began, in localStorage,
 * and elapsed time is always derived from it — never accumulated by a tick.
 * That also makes it immune to a throttled background tab, which is where
 * interval-counting timers quietly lose minutes.
 *
 * Exactly one session runs at a time. Two would mean neither number is true.
 */
import { create } from 'zustand';

import type { NodeType } from '@/types/node';

const KEY = 'brain_session';
const LEGACY_KEY = 'oscar_session';

/**
 * Types you cannot spend an hour on. The roadmap said "a course or project",
 * but the honest boundary is the other way round: a paper is read, a document
 * is written, an application is worked on. Only these five are excluded — a
 * person is not a task, and a habit is ticked rather than timed.
 */
const UNTIMEABLE = new Set<NodeType>(['habit', 'ritual', 'person', 'area', 'link']);

export const isTimeable = (type: NodeType): boolean => !UNTIMEABLE.has(type);

/** Past this, a running timer is far likelier to have been forgotten than to
 *  be real work, so the UI says so rather than filing a 14-hour session. */
export const IMPLAUSIBLE_MINUTES = 8 * 60;

/** Under this, there is nothing worth recording. */
export const MIN_MINUTES = 1;

export interface RunningSession {
  nodeId: string;
  /** Title at the moment it started, so the bar can render without a lookup. */
  title: string;
  /** Epoch ms. The single source of truth for elapsed time. */
  startedAt: number;
}

function read(): RunningSession | null {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { nodeId, title, startedAt } = parsed as Partial<RunningSession>;
    if (typeof nodeId !== 'string' || typeof startedAt !== 'number') return null;
    return { nodeId, title: typeof title === 'string' ? title : 'Untitled', startedAt };
  } catch {
    return null;
  }
}

function write(session: RunningSession | null): void {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else {
      localStorage.removeItem(KEY);
      localStorage.removeItem(LEGACY_KEY);
    }
  } catch {
    // A full or blocked storage is not a reason to refuse to time something.
  }
}

interface SessionStore {
  running: RunningSession | null;
  start: (nodeId: string, title: string) => void;
  /** Clears the timer and hands back what it measured, for the caller to file. */
  stop: () => { session: RunningSession; minutes: number } | null;
}

export const useSession = create<SessionStore>((set, get) => ({
  running: read(),
  start: (nodeId, title) => {
    const session: RunningSession = { nodeId, title, startedAt: Date.now() };
    write(session);
    set({ running: session });
  },
  stop: () => {
    const session = get().running;
    write(null);
    set({ running: null });
    return session ? { session, minutes: minutesSince(session.startedAt) } : null;
  },
}));

export const startSession = (nodeId: string, title: string): void => {
  useSession.getState().start(nodeId, title);
};

export const minutesSince = (startedAt: number, now = Date.now()): number =>
  Math.max(0, Math.round((now - startedAt) / 60_000));

/** `1:04:11` while running, so the seconds visibly move; the filed event keeps
 *  whole minutes, which is the resolution anyone actually reasons about. */
export function clock(startedAt: number, now = Date.now()): string {
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${String(h)}:${pad(m)}:${pad(s)}` : `${String(m)}:${pad(s)}`;
}

/** `2h 05m`, for durations already filed. */
export function duration(minutes: number): string {
  if (minutes < 60) return `${String(minutes)}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${String(h)}h` : `${String(h)}h ${String(m).padStart(2, '0')}m`;
}
