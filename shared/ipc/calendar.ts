export type CalendarProvider = 'google' | 'apple';
export type CalendarRecurrence = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type CalendarWriteScope = 'this' | 'future' | 'series';

export interface CalendarSource {
  key: string;
  id: string;
  provider: CalendarProvider;
  name: string;
  account: string;
  /** The calendar's own colour, `#rrggbb`, or null when the provider gives none. */
  color: string | null;
  primary: boolean;
  readOnly: boolean;
  visible: boolean;
}

export interface CalendarEvent {
  key: string;
  id: string;
  calendarKey: string;
  calendarId: string;
  provider: CalendarProvider;
  calendarName: string;
  title: string;
  notes: string;
  location: string;
  start: string;
  end: string;
  timeZone: string;
  allDay: boolean;
  recurrenceRule: string | null;
  recurringEventId: string | null;
  readOnly: boolean;
  externalUrl: string | null;
  revision: string;
  reminderMinutes?: number | null;
}

export interface CalendarDraft {
  provider: CalendarProvider;
  calendarId: string;
  title: string;
  notes: string;
  location: string;
  start: string;
  end: string;
  timeZone: string;
  allDay: boolean;
  recurrence: CalendarRecurrence | null;
  keepRecurrence: boolean;
  reminderMinutes?: number | null;
}

export type CalendarMutation =
  | { kind: 'create'; draft: CalendarDraft }
  | { kind: 'update'; event: CalendarEvent; draft: CalendarDraft; scope: CalendarWriteScope }
  | { kind: 'delete'; event: CalendarEvent; scope: CalendarWriteScope };

export interface CalendarChangeResult {
  event: CalendarEvent | null;
  text: string;
}

export interface CalendarConnection {
  state: 'connected' | 'disconnected' | 'unconfigured' | 'permission-required' | 'error';
  detail: string;
  account: string | null;
}

export interface CalendarStatus {
  google: CalendarConnection;
  apple: CalendarConnection;
}

export interface CalendarSnapshot {
  status: CalendarStatus;
  calendars: CalendarSource[];
  events: CalendarEvent[];
  syncedAt: string;
  range: { start: string; end: string };
  warnings: string[];
}

export interface CalendarBridge {
  status: () => Promise<CalendarStatus>;
  connectGoogle: (client: { clientId: string; clientSecret: string }) => Promise<CalendarStatus>;
  disconnectGoogle: () => Promise<CalendarStatus>;
  requestApple: () => Promise<CalendarStatus>;
  read: (range: { start: string; end: string }) => Promise<CalendarSnapshot>;
  setVisible: (calendarKey: string, visible: boolean) => Promise<CalendarSource[]>;
  preview: (mutation: CalendarMutation) => Promise<{ mutation: CalendarMutation; calendarName: string }>;
  apply: (mutation: CalendarMutation) => Promise<CalendarChangeResult>;
  onChanged: (listener: () => void) => () => void;
}

export const CALENDAR_CHANNELS = {
  status: 'brain:calendar:status',
  connectGoogle: 'brain:calendar:connect-google',
  disconnectGoogle: 'brain:calendar:disconnect-google',
  requestApple: 'brain:calendar:request-apple',
  read: 'brain:calendar:read',
  setVisible: 'brain:calendar:set-visible',
  preview: 'brain:calendar:preview',
  apply: 'brain:calendar:apply',
  changed: 'brain:calendar:changed',
} as const;
