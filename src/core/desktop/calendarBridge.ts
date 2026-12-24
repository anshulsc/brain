import type { CalendarBridge, CalendarConnection, CalendarStatus } from '@shared/ipc/calendar';

const CONNECTION_STATES = ['connected', 'disconnected', 'unconfigured', 'permission-required', 'error'] as const;

function isConnection(value: unknown): value is CalendarConnection {
  if (typeof value !== 'object' || value === null) return false;
  const connection = value as Record<string, unknown>;
  return CONNECTION_STATES.some((state) => state === connection.state) &&
    typeof connection.detail === 'string' &&
    (connection.account === null || typeof connection.account === 'string');
}

export function readCalendarStatus(value: unknown): CalendarStatus {
  if (typeof value !== 'object' || value === null) throw new Error('Calendar connections returned an invalid status.');
  const status = value as Record<string, unknown>;
  if (!isConnection(status.google) || !isConnection(status.apple)) {
    throw new Error('Calendar connections returned an incomplete provider status.');
  }
  return value as CalendarStatus;
}

declare global {
  interface Window {
    brainCalendar?: CalendarBridge;
  }
}

export function calendarBridge(): CalendarBridge {
  const bridge = window.brainCalendar;
  if (!bridge) throw new Error('Calendar connections are available only in the Mac app.');
  return bridge;
}

export function calendarError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': ([A-Za-z]*Error: )?/, '');
}

export type {
  CalendarBridge,
  CalendarChangeResult,
  CalendarConnection,
  CalendarDraft,
  CalendarEvent,
  CalendarMutation,
  CalendarProvider,
  CalendarRecurrence,
  CalendarSnapshot,
  CalendarSource,
  CalendarStatus,
  CalendarWriteScope,
} from '@shared/ipc/calendar';
