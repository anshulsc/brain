import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { calendarError, calendarInstant, validateRange } from './model.js';
import { AppleCalendar } from './apple.js';
import { GoogleCalendar } from './google.js';
import type {
  CalendarChangeResult,
  CalendarMutation,
  CalendarSnapshot,
  CalendarSource,
  CalendarStatus,
} from '../../../shared/ipc/calendar.js';

interface Preferences {
  hidden: string[];
}

export class CalendarService {
  readonly google = new GoogleCalendar();
  readonly apple = new AppleCalendar();

  private preferencesFile(): string {
    return join(app.getPath('userData'), 'calendar-preferences.json');
  }

  private preferences(): Preferences {
    if (!existsSync(this.preferencesFile())) return { hidden: [] };
    const parsed: unknown = JSON.parse(readFileSync(this.preferencesFile(), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) throw new Error('Calendar preferences are invalid.');
    const hidden = (parsed as Record<string, unknown>).hidden;
    if (!Array.isArray(hidden) || !hidden.every((item) => typeof item === 'string')) {
      throw new Error('Calendar preferences are invalid.');
    }
    return { hidden };
  }

  async status(): Promise<CalendarStatus> {
    const [google, apple] = await Promise.all([Promise.resolve(this.google.status()), this.apple.status()]);
    return { google, apple };
  }

  async requestApple(): Promise<CalendarStatus> {
    await this.apple.requestPermission();
    return this.status();
  }

  private async calendarsWithWarnings(): Promise<{ calendars: CalendarSource[]; warnings: string[] }> {
    const hidden = new Set(this.preferences().hidden);
    const results = await Promise.allSettled([this.google.calendars(), this.apple.calendars()]);
    const calendars = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []).sort((a, b) =>
      a.provider.localeCompare(b.provider) || Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name),
    ).map((calendar) => ({ ...calendar, visible: !hidden.has(calendar.key) }));
    const warnings = results.flatMap((result, index) => result.status === 'rejected'
      ? [`${index === 0 ? 'Google Calendar' : 'Apple Calendar'}: ${calendarError(result.reason)}`]
      : []);
    return { calendars, warnings };
  }

  private async calendars(): Promise<CalendarSource[]> {
    return (await this.calendarsWithWarnings()).calendars;
  }

  async read(value: unknown): Promise<CalendarSnapshot> {
    const range = validateRange(value);
    const { calendars, warnings: sourceWarnings } = await this.calendarsWithWarnings();
    const visible = calendars.filter((calendar) => calendar.visible);
    const results = await Promise.allSettled(visible.map(async (calendar) =>
      calendar.provider === 'google'
        ? this.google.events(calendar, range)
        : this.apple.events(calendar, range),
    ));
    const events = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
    const warnings = results.flatMap((result, index) => result.status === 'rejected'
      ? [`${visible[index]?.name ?? 'Calendar'}: ${calendarError(result.reason)}`]
      : []);
    events.sort((a, b) => calendarInstant(a.start, a.allDay) - calendarInstant(b.start, b.allDay) || a.title.localeCompare(b.title));
    return {
      status: await this.status(), calendars, events, syncedAt: new Date().toISOString(), range,
      warnings: [...sourceWarnings, ...warnings],
    };
  }

  async setVisible(key: string, visible: boolean): Promise<CalendarSource[]> {
    if (typeof key !== 'string' || key.length > 1200 || typeof visible !== 'boolean') throw new Error('Invalid calendar visibility request.');
    const preferences = this.preferences();
    const hidden = new Set(preferences.hidden);
    if (visible) hidden.delete(key);
    else hidden.add(key);
    writeFileSync(this.preferencesFile(), JSON.stringify({ hidden: [...hidden] }), { mode: 0o600 });
    return this.calendars();
  }

  async preview(value: CalendarMutation): Promise<{ mutation: CalendarMutation; calendarName: string }> {
    const calendars = await this.calendars();
    const calendarId = value.kind === 'delete' ? value.event.calendarId : value.draft.calendarId;
    const provider = value.kind === 'delete' ? value.event.provider : value.draft.provider;
    const source = calendars.find((calendar) => calendar.provider === provider && calendar.id === calendarId);
    if (!source) throw new Error('The selected calendar is no longer available. Refresh before writing.');
    if (source.readOnly) throw new Error(`The calendar “${source.name}” is read-only.`);
    if (value.kind !== 'create' && (value.event.provider !== source.provider || value.event.calendarId !== source.id)) {
      throw new Error('Calendar provider and event do not match.');
    }
    if (value.kind === 'update' && value.draft.calendarId !== value.event.calendarId) {
      throw new Error('Moving events between calendars is not supported. Create a reviewed copy instead.');
    }
    const mutation = provider === 'google' ? await this.google.preview(value) : value;
    return { mutation, calendarName: source.name };
  }

  async apply(value: CalendarMutation): Promise<CalendarChangeResult> {
    const checked = await this.preview(value);
    const provider = checked.mutation.kind === 'delete' ? checked.mutation.event.provider : checked.mutation.draft.provider;
    return (provider === 'google' ? this.google : this.apple).apply(checked.mutation, checked.calendarName);
  }

  stop(): void {
    this.apple.stop();
  }
}
