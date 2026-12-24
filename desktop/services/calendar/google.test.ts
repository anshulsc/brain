import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarDraft, CalendarEvent, CalendarSource } from '../../../shared/ipc/calendar.js';

const fetch = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>());
vi.mock('electron', () => ({ app: { getPath: () => '/nowhere' }, net: { fetch }, safeStorage: {}, shell: {} }));
vi.mock('../security/keychain.js', () => ({ decryptKeychainSecret: (value: string) => Promise.resolve(value) }));
vi.mock('node:fs', () => ({
  existsSync: () => true,
  readFileSync: () => JSON.stringify({ clientId: 'id', clientSecret: 'hush', refreshToken: 'refresh' }),
  unlinkSync: vi.fn(),
  writeFileSync: vi.fn(),
}));

const { GoogleCalendar } = await import('./google.js');
const { googleUpdateBody } = await import('./googleModel.js');

const source: CalendarSource = {
  key: 'google:me', id: 'me', provider: 'google', name: 'Personal', account: 'Google', color: '#4285f4', primary: true, readOnly: false, visible: true,
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const raw = (id: string, start: string, end: string, extra: object = {}): object =>
  ({ id, summary: id, start: { dateTime: start, timeZone: 'Europe/Berlin' }, end: { dateTime: end, timeZone: 'Europe/Berlin' }, etag: `"${id}"`, ...extra });
const week = { start: '2026-12-21T00:00:00+01:00', end: '2026-12-28T00:00:00+01:00' };

/** Answers sign-in itself, and passes calendar reads to `list`. */
function serve(list: (params: URLSearchParams, url: URL, init?: RequestInit) => Response): void {
  fetch.mockImplementation((address, init) => {
    const url = new URL(address);
    return Promise.resolve(url.hostname === 'oauth2.googleapis.com'
      ? json({ access_token: 'token', scope: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events' })
      : list(url.searchParams, url, init));
  });
}

beforeEach(() => { fetch.mockReset(); });

describe('reading Google Calendar', () => {
  it('starts over when Google has forgotten the sync token', async () => {
    let reads = 0;
    serve((params) => {
      reads += 1;
      if (params.has('syncToken')) return json({ error: { code: 410, message: 'Sync token is no longer valid, a full sync is required.' } }, 410);
      return json({ items: [raw(`read-${String(reads)}`, '2026-12-24T09:00:00+01:00', '2026-12-24T10:00:00+01:00')], nextSyncToken: 'next' });
    });
    const google = new GoogleCalendar();
    await google.events(source, week);
    expect((await google.events(source, week)).map((event) => event.id)).toEqual(['read-3']);
  });

  it('gives each caller the dates it asked for when two read at once', async () => {
    serve((params) => json({ items: [raw(params.get('timeMin') ?? '', params.get('timeMin') ?? '', params.get('timeMax') ?? '')], nextSyncToken: 'next' }));
    const google = new GoogleCalendar();
    const next = { start: '2026-12-28T00:00:00+01:00', end: '2027-01-04T00:00:00+01:00' };
    const [now, later] = await Promise.all([google.events(source, week), google.events(source, next)]);
    expect(now.map((event) => event.id)).toEqual([week.start]);
    expect(later.map((event) => event.id)).toEqual([next.start]);
  });

  it('compares instants, not text, across time zones, and never asks Google to sort', async () => {
    serve((params) => {
      expect(params.has('orderBy')).toBe(false);
      // 20:00 in New York on the 27th is 02:00 on the 28th in Berlin, after this week ends.
      return json({ items: [raw('late', '2026-12-27T20:00:00-05:00', '2026-12-27T21:00:00-05:00'), raw('in', '2026-12-27T12:00:00-05:00', '2026-12-27T13:00:00-05:00')], nextSyncToken: 'next' });
    });
    expect((await new GoogleCalendar().events(source, week)).map((event) => event.id)).toEqual(['in']);
  });

  it('says why sign-in failed', async () => {
    fetch.mockResolvedValue(json({ error: 'invalid_request', error_description: 'client_secret is missing.' }, 400));
    await expect(new GoogleCalendar().events(source, week)).rejects.toThrow('client_secret is missing.');
  });
});

const occurrence: CalendarEvent = {
  key: 'k', id: 'series_20261224', calendarKey: 'google:me', calendarId: 'me', provider: 'google', calendarName: 'Personal',
  title: 'Standup', notes: '', location: '', start: '2026-12-24T09:00:00+01:00', end: '2026-12-24T09:30:00+01:00', timeZone: 'Europe/Berlin',
  allDay: false, recurrenceRule: null, recurringEventId: 'series', readOnly: false, externalUrl: null, revision: '"occurrence"', reminderMinutes: 10,
};
const parent: CalendarEvent = { ...occurrence, id: 'series', recurringEventId: null, recurrenceRule: 'RRULE:FREQ=WEEKLY', start: '2026-09-03T09:00:00+02:00', end: '2026-09-03T09:30:00+02:00', revision: '"series"' };
const draft: CalendarDraft = {
  provider: 'google', calendarId: 'me', title: 'Standup', notes: '', location: '', start: occurrence.start, end: occurrence.end,
  timeZone: 'Europe/Berlin', allDay: false, recurrence: null, keepRecurrence: true, reminderMinutes: 10,
};

describe('changing Google Calendar', () => {
  it('leaves dates, repeat rule and reminders alone when only the title changes', () => {
    const body = googleUpdateBody({ kind: 'update', event: occurrence, draft: { ...draft, title: 'Sync' }, scope: 'series' }, parent);
    expect(body).toEqual({ summary: 'Sync', description: '', location: '' });
  });

  it('moves a series in time without moving its first day', () => {
    const later = { ...draft, start: '2026-12-24T10:00:00+01:00', end: '2026-12-24T11:00:00+01:00' };
    expect(googleUpdateBody({ kind: 'update', event: occurrence, draft: later, scope: 'series' }, parent)).toMatchObject({
      start: { dateTime: '2026-09-03T08:00:00.000Z', timeZone: 'Europe/Berlin' },
      end: { dateTime: '2026-09-03T09:00:00.000Z', timeZone: 'Europe/Berlin' },
    });
  });

  it('refuses to move a whole series to another day, or to promise "future" edits', async () => {
    const friday = { ...draft, start: '2026-12-25T09:00:00+01:00', end: '2026-12-25T09:30:00+01:00' };
    expect(() => googleUpdateBody({ kind: 'update', event: occurrence, draft: friday, scope: 'series' }, parent)).toThrow('another day');
    await expect(new GoogleCalendar().preview({ kind: 'delete', event: occurrence, scope: 'future' })).rejects.toThrow('entire series');
  });

  it('writes the revision that was reviewed, so a newer change is not overwritten', async () => {
    const seen: (string | null)[] = [];
    serve((_, url, init) => {
      if (init?.method === 'PATCH') {
        seen.push(new Headers(init.headers).get('If-Match'));
        expect(url.pathname).toMatch(/\/series$/);
        return json(raw('series', parent.start, parent.end, { recurrence: ['RRULE:FREQ=WEEKLY'] }));
      }
      return json(raw('series', parent.start, parent.end, { recurrence: ['RRULE:FREQ=WEEKLY'], etag: seen.length ? '"newer"' : '"series"' }));
    });
    const google = new GoogleCalendar();
    const reviewed = await google.preview({ kind: 'update', event: occurrence, draft: { ...draft, title: 'Sync' }, scope: 'series' });
    await google.apply(await google.preview(reviewed), 'Personal');
    expect(seen).toEqual(['"series"']);
  });

  it('names the calendar, and does not list a new series beside its own occurrences', async () => {
    serve((_, _url, init) => init?.method === 'POST'
      ? json(raw('new', '2026-12-24T09:00:00+01:00', '2026-12-24T10:00:00+01:00', { recurrence: ['RRULE:FREQ=WEEKLY'] }))
      : json({ items: [], nextSyncToken: 'next' }));
    const google = new GoogleCalendar();
    await google.events(source, week);
    const result = await google.apply({ kind: 'create', draft: { ...draft, recurrence: 'weekly', keepRecurrence: false } }, 'Personal');
    expect(result.text).toBe('Created “new” in Personal on Google Calendar.');
    expect(await google.events(source, week)).toEqual([]);
  });
});
