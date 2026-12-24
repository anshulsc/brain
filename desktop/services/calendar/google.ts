import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { app, net, safeStorage, shell } from 'electron';
import { decryptKeychainSecret } from '../security/keychain.js';
import { calendarError, calendarInstant, calendarKey, hexColor } from './model.js';
import { googleEvent, googleEventBody, googleUpdateBody, object, string } from './googleModel.js';
import type {
  CalendarChangeResult,
  CalendarConnection,
  CalendarEvent,
  CalendarMutation,
  CalendarSource,
} from '../../../shared/ipc/calendar.js';

const API = 'https://www.googleapis.com/calendar/v3';
const TOKEN = 'https://oauth2.googleapis.com/token';
const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];
const ACCOUNT = 'Google';
const MAX_PAGES = 20;

interface SavedConnection {
  clientId: string;
  /** Keychain-encrypted, like the token. Google gives Desktop clients one and usually asks for it. */
  clientSecret: string | null;
  refreshToken: string;
}

/** Google's status has to survive as a number: its wording never mentions 410. */
export class CalendarHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Cache {
  events: Map<string, CalendarEvent>;
  range: { start: string; end: string };
  syncToken: string;
}

function file(): string {
  return join(app.getPath('userData'), 'calendar-google.json');
}

export async function responseJson(response: Response): Promise<unknown> {
  const body = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`Calendar provider returned ${String(response.status)} instead of JSON.`);
  }
  if (!response.ok) {
    // The calendar API nests its message; the sign-in endpoint sends plain strings.
    const failure = object(parsed);
    const detail = string(object(failure.error).message) || string(failure.error_description) || string(failure.error);
    throw new CalendarHttpError(response.status, detail || `Calendar request failed (${String(response.status)}).`);
  }
  return parsed;
}

function saved(): SavedConnection | null {
  if (!existsSync(file())) return null;
  const value = object(JSON.parse(readFileSync(file(), 'utf8')) as unknown);
  const clientId = string(value.clientId);
  const refreshToken = string(value.refreshToken);
  if (!clientId || !refreshToken) throw new Error('The saved Google Calendar connection is invalid. Reconnect it.');
  return { clientId, clientSecret: string(value.clientSecret) || null, refreshToken };
}

async function encrypted(secret: string): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('The macOS Keychain is unavailable.');
  return (await safeStorage.encryptStringAsync(secret)).toString('base64');
}

async function requestToken(parameters: URLSearchParams): Promise<Record<string, unknown>> {
  const response = await net.fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: parameters,
    signal: AbortSignal.timeout(30_000),
  });
  return object(await responseJson(response));
}

const TOKEN_REFRESH_SKEW_MS = 60_000;

async function refreshToken(
  connection: SavedConnection,
): Promise<{ accessToken: string; expiresAt: number }> {
  const token = await requestToken(new URLSearchParams({
    client_id: connection.clientId,
    ...(connection.clientSecret ? { client_secret: await decryptKeychainSecret(connection.clientSecret) } : {}),
    refresh_token: await decryptKeychainSecret(connection.refreshToken),
    grant_type: 'refresh_token',
  }));
  const access = string(token.access_token);
  if (!access) throw new Error('Google did not return an access token. Reconnect Google Calendar.');
  if (!SCOPES.every((scope) => string(token.scope).split(' ').includes(scope))) {
    throw new Error('Google did not grant the required calendar access. Reconnect and allow both calendar permissions.');
  }
  const expiresInSec =
    typeof token.expires_in === 'number' && Number.isFinite(token.expires_in) && token.expires_in > 0
      ? token.expires_in
      : 3_600;
  return {
    accessToken: access,
    expiresAt: Date.now() + expiresInSec * 1_000,
  };
}

async function exchangeCode(clientId: string, clientSecret: string, code: string, verifier: string, redirect: string): Promise<SavedConnection> {
  const token = await requestToken(new URLSearchParams({
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirect,
  }));
  const refresh = string(token.refresh_token);
  if (!refresh) throw new Error('Google did not return a refresh token. Reconnect and allow offline calendar access.');
  if (!SCOPES.every((scope) => string(token.scope).split(' ').includes(scope))) {
    throw new Error('Reconnect Google Calendar and allow both requested calendar permissions.');
  }
  return {
    clientId,
    clientSecret: clientSecret ? await encrypted(clientSecret) : null,
    refreshToken: await encrypted(refresh),
  };
}

async function browserAuthorization(clientId: string, clientSecret: string): Promise<SavedConnection> {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  let succeed: ((result: { code: string; redirect: string }) => void) | undefined;
  let fail: ((reason: Error) => void) | undefined;
  const callback = new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    succeed = resolve;
    fail = reject;
  });
  const server: Server = createServer((request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1');
    } catch {
      response.writeHead(400).end('Bad request');
      return;
    }
    if (url.pathname !== '/oauth/callback') {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    });
    if (url.searchParams.get('state') !== state) {
      response.end('<h1>Could not connect</h1><p>Return to Brain and retry.</p>');
      fail?.(new Error('Google OAuth state did not match.'));
      return;
    }
    const code = url.searchParams.get('code');
    if (!code) {
      response.end('<h1>Not connected</h1><p>Return to Brain.</p>');
      fail?.(new Error(url.searchParams.get('error') ?? 'Google Calendar authorization was cancelled.'));
      return;
    }
    response.end('<h1>Google Calendar connected</h1><p>You can close this window and return to Brain.</p>');
    const address = server.address() as AddressInfo | null;
    if (!address) {
      fail?.(new Error('The local OAuth listener has no address.'));
      return;
    }
    succeed?.({ code, redirect: `http://127.0.0.1:${String(address.port)}/oauth/callback` });
  });
  server.on('error', (error) => {
    fail?.(error instanceof Error ? error : new Error(String(error)));
  });
  const timeout = setTimeout(() => {
    server.closeAllConnections();
    server.close();
    fail?.(new Error('Google sign-in timed out. Please retry.'));
  }, 120_000);
  timeout.unref();
  try {
    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off('error', onError);
        resolve();
      };
      server.once('listening', onListening);
      server.once('error', onError);
    });
    const address = server.address() as AddressInfo | null;
    if (!address) throw new Error('Could not open the local OAuth listener.');
    const redirect = `http://127.0.0.1:${String(address.port)}/oauth/callback`;
    const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorization.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent select_account',
    }).toString();
    await shell.openExternal(authorization.toString());
    const result = await callback;
    return await exchangeCode(clientId, clientSecret, result.code, verifier, redirect);
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
  }
}

export class GoogleCalendar {
  private readonly caches = new Map<string, Cache>();
  private readonly syncing = new Map<string, Promise<Cache>>();
  private tokenCache: { accessToken: string; expiresAt: number } | null = null;
  private tokenInFlight: Promise<string> | null = null;

  status(): CalendarConnection {
    try {
      return saved()
        ? { state: 'connected', detail: 'Connected with read/write event access.', account: ACCOUNT }
        : { state: 'disconnected', detail: 'Add a Google Desktop OAuth client ID to connect.', account: null };
    } catch (error) {
      return { state: 'error', detail: calendarError(error), account: null };
    }
  }

  configured(clientId: string): boolean {
    return /^[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(clientId.trim());
  }

  async connect(clientId: string, clientSecret: string): Promise<void> {
    if (!this.configured(clientId)) throw new Error('Enter a valid Google Desktop OAuth client ID.');
    const connection = await browserAuthorization(clientId.trim(), clientSecret.trim());
    this.caches.clear();
    this.tokenCache = null;
    this.tokenInFlight = null;
    writeFileSync(file(), JSON.stringify(connection), { mode: 0o600 });
  }

  disconnect(): void {
    this.caches.clear();
    this.syncing.clear();
    this.tokenCache = null;
    this.tokenInFlight = null;
    if (existsSync(file())) unlinkSync(file());
  }

  private connection(): SavedConnection {
    const connection = saved();
    if (!connection) throw new Error('Google Calendar is not connected.');
    return connection;
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (forceRefresh) {
      this.tokenCache = null;
    } else if (this.tokenCache && Date.now() < this.tokenCache.expiresAt - TOKEN_REFRESH_SKEW_MS) {
      return this.tokenCache.accessToken;
    }
    if (this.tokenInFlight) return this.tokenInFlight;
    const task = refreshToken(this.connection())
      .then((fresh) => {
        this.tokenCache = fresh;
        return fresh.accessToken;
      })
      .finally(() => {
        if (this.tokenInFlight === task) this.tokenInFlight = null;
      });
    this.tokenInFlight = task;
    return task;
  }

  private async api(path: string, init: RequestInit = {}, retry = true): Promise<unknown> {
    const access = await this.getAccessToken(!retry);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${access}`);
    const response = await net.fetch(`${API}${path}`, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(30_000),
    });
    if (response.status === 401 && retry) {
      this.tokenCache = null;
      return this.api(path, init, false);
    }
    if (response.status === 204) return null;
    return responseJson(response);
  }

  async calendars(): Promise<CalendarSource[]> {
    if (!saved()) return [];
    const items: unknown[] = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({ maxResults: '250', ...(pageToken ? { pageToken } : {}) });
      const result = object(await this.api(`/users/me/calendarList?${params.toString()}`));
      if (Array.isArray(result.items)) items.push(...(result.items as unknown[]));
      pageToken = string(result.nextPageToken);
    } while (pageToken);
    const sources = items.flatMap((value): CalendarSource[] => {
      const item = object(value);
      const id = string(item.id);
      if (!id || item.deleted === true || item.hidden === true) return [];
      const role = string(item.accessRole);
      return [{
        key: calendarKey('google', id),
        id,
        provider: 'google',
        name: string(item.summaryOverride) || string(item.summary) || 'Untitled calendar',
        account: ACCOUNT,
        color: hexColor(item.backgroundColor),
        primary: item.primary === true,
        readOnly: ['freeBusyReader', 'reader', 'commenter'].includes(role),
        visible: true,
      }];
    });
    const activeIds = new Set(sources.map((source) => source.id));
    for (const cachedId of this.caches.keys()) {
      if (!activeIds.has(cachedId)) this.caches.delete(cachedId);
    }
    return sources;
  }

  /** One sync at a time per calendar. A later caller may need other dates, so it takes its own turn. */
  private sync(source: CalendarSource, range: { start: string; end: string }): Promise<Cache> {
    const turn = (this.syncing.get(source.id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.syncPages(source, range));
    this.syncing.set(source.id, turn);
    return turn.finally(() => {
      if (this.syncing.get(source.id) === turn) this.syncing.delete(source.id);
    });
  }

  private async syncPages(source: CalendarSource, range: { start: string; end: string }): Promise<Cache> {
    const known = this.caches.get(source.id);
    const covered = known !== undefined &&
      Date.parse(range.start) >= Date.parse(known.range.start) && Date.parse(range.end) <= Date.parse(known.range.end);
    const cache = covered ? known : { events: new Map<string, CalendarEvent>(), range, syncToken: '' };
    let pageToken = '';
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ maxResults: '2500', singleEvents: 'true' });
      if (cache.syncToken) params.set('syncToken', cache.syncToken);
      else {
        params.set('timeMin', cache.range.start);
        params.set('timeMax', cache.range.end);
      }
      if (pageToken) params.set('pageToken', pageToken);
      let result: Record<string, unknown>;
      try {
        result = object(await this.api(`/calendars/${encodeURIComponent(source.id)}/events?${params.toString()}`));
      } catch (error) {
        // 410: Google has forgotten this token. Start over with a full read.
        if (cache.syncToken && error instanceof CalendarHttpError && error.status === 410) {
          this.caches.delete(source.id);
          return this.syncPages(source, range);
        }
        throw error;
      }
      const items = Array.isArray(result.items) ? result.items : [];
      for (const value of items) {
        const id = string(object(value).id);
        if (id) cache.events.delete(id);
        const event = googleEvent(value, source);
        if (event) cache.events.set(event.id, event);
      }
      pageToken = string(result.nextPageToken);
      if (!pageToken) {
        const token = string(result.nextSyncToken);
        if (!token) throw new Error('Google Calendar did not return a sync token.');
        cache.syncToken = token;
        this.caches.set(source.id, cache);
        return cache;
      }
    }
    throw new Error('Google Calendar returned too many pages in one sync. Refresh to retry.');
  }

  async events(source: CalendarSource, range: { start: string; end: string }): Promise<CalendarEvent[]> {
    const cache = await this.sync(source, range);
    const from = Date.parse(range.start);
    const to = Date.parse(range.end);
    return [...cache.events.values()].filter((event) =>
      calendarInstant(event.start, event.allDay) < to && calendarInstant(event.end, event.allDay) > from);
  }

  /** The series itself never appears in a read, only its occurrences, which the next sync brings. */
  private remember(event: CalendarEvent): void {
    if (event.recurrenceRule === null) this.caches.get(event.calendarId)?.events.set(event.id, event);
  }

  private async series(event: CalendarEvent, seriesId: string): Promise<CalendarEvent> {
    const value = await this.api(`/calendars/${encodeURIComponent(event.calendarId)}/events/${encodeURIComponent(seriesId)}`);
    const parent = googleEvent(value, this.source(event.calendarId, event.calendarName, event.readOnly));
    if (!parent) throw new Error('Google Calendar no longer has this event series. Refresh before retrying.');
    return parent;
  }

  async preview(mutation: CalendarMutation): Promise<CalendarMutation> {
    if (mutation.kind === 'create') return mutation;
    const { event, scope } = mutation;
    if (scope === 'future') {
      throw new Error('Google Calendar can change this occurrence or the entire series here, not this and future occurrences.');
    }
    if (event.recurringEventId === null) return mutation;
    if (scope === 'this') {
      if (mutation.kind === 'update' && !mutation.draft.keepRecurrence && mutation.draft.recurrence !== null) {
        throw new Error('Choose the entire series to change how it repeats.');
      }
      return mutation;
    }
    // Already reviewed: keep the revision the person saw, so a newer change is not overwritten.
    if (event.id === event.recurringEventId) return mutation;
    const parent = await this.series(event, event.recurringEventId);
    return { ...mutation, event: { ...event, id: parent.id, revision: parent.revision, readOnly: parent.readOnly } };
  }

  async apply(mutation: CalendarMutation, calendarName: string): Promise<CalendarChangeResult> {
    if (mutation.kind === 'create') {
      const draft = mutation.draft;
      const id = randomUUID().replaceAll('-', '');
      const body = { ...googleEventBody(draft), id };
      const value = await this.api(`/calendars/${encodeURIComponent(draft.calendarId)}/events?sendUpdates=none`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const event = googleEvent(value, this.source(draft.calendarId, calendarName, false));
      if (!event) throw new Error('Google created the event but returned an invalid response. Refresh before retrying.');
      this.remember(event);
      return { event, text: `Created “${event.title}” in ${event.calendarName} on Google Calendar.` };
    }
    const previous = mutation.event;
    if (previous.provider !== 'google') throw new Error('An Apple event cannot be written through Google Calendar.');
    if (previous.readOnly) throw new Error('This Google Calendar event is read-only.');
    const target = `/calendars/${encodeURIComponent(previous.calendarId)}/events/${encodeURIComponent(previous.id)}?sendUpdates=none`;
    if (mutation.kind === 'delete') {
      await this.api(target, { method: 'DELETE', headers: { 'If-Match': previous.revision } });
      this.caches.get(previous.calendarId)?.events.delete(previous.id);
      return { event: null, text: `Deleted “${previous.title}” from Google Calendar.` };
    }
    const parent = mutation.scope === 'series' && previous.recurringEventId ? await this.series(previous, previous.recurringEventId) : null;
    const value = await this.api(target, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': previous.revision },
      body: JSON.stringify(googleUpdateBody(mutation, parent)),
    });
    const event = googleEvent(value, this.source(previous.calendarId, calendarName, false));
    if (!event) throw new Error('Google updated the event but returned an invalid response. Refresh before retrying.');
    this.remember(event);
    return { event, text: `Updated “${event.title}” in ${event.calendarName} on Google Calendar.` };
  }

  private source(calendarId: string, name: string, readOnly: boolean): CalendarSource {
    return { key: calendarKey('google', calendarId), id: calendarId, provider: 'google', name, account: ACCOUNT, color: null, primary: false, readOnly, visible: true };
  }
}
