/**
 * Optional zero-infra error beacon. Disabled by default unless
 * `VITE_ERROR_BEACON_URL` is configured (for self-hosted RTDB deployments).
 */
import { auth } from '@/core/data/firebase';
import { log } from '@/core/utils/log';

const RTDB = (import.meta.env.VITE_ERROR_BEACON_URL || '').trim().replace(/\/+$/, '');
const APP = 'brain';
const DEDUPESPAN = 10_000;

/* Size caps mirror the RTDB rules validation (shared/rules/database.rules.json),
 * slightly under where the wire needs headroom. The rules are the last word;
 * these just keep a giant clip from being posted and rejected in vain. */
const MAX_MSG = 900;
const MAX_URL = 480;
const MAX_SRC = 480;
const MAX_STACK = 999;

export interface BeaconInput {
  msg: string;
  src?: string;
  line?: number;
  col?: number;
  stack?: string;
  url?: string;
  appVersion?: string;
  ts?: number;
}

export interface BeaconPayload {
  msg: string;
  url: string;
  ts: number;
  src?: string;
  line?: number;
  col?: number;
  stack?: string;
  appVersion?: string;
}

const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, max - 1) + '…' : s);

/**
 * Shape and truncate one crash report into exactly what the rules accept.
 * Anything missing from a raw event (cross-origin scripts give 'Script
 * error.' and nothing else) still yields a well-formed payload.
 */
export function toBeaconPayload(input: BeaconInput): BeaconPayload {
  const out: BeaconPayload = {
    msg: clip(input.msg || 'unknown error', MAX_MSG),
    url: clip(input.url ?? '', MAX_URL),
    ts: input.ts ?? Date.now(),
  };
  if (input.src) out.src = clip(input.src, MAX_SRC);
  if (typeof input.line === 'number' && Number.isFinite(input.line)) out.line = Math.round(input.line);
  if (typeof input.col === 'number' && Number.isFinite(input.col)) out.col = Math.round(input.col);
  if (input.stack) out.stack = clip(input.stack, MAX_STACK);
  if (input.appVersion) out.appVersion = clip(input.appVersion, 60);
  return out;
}

/**
 * "Same message again within 10 s?" The map doubles as a small LRU: expired
 * keys are evicted on every call so a long-lived page can't grow it forever.
 * Mutating `sent` is deliberate — the caller owns exactly one map per app.
 */
export function shouldSend(sent: Map<string, number>, msg: string, now: number): boolean {
  for (const [key, at] of sent) if (now - at > DEDUPESPAN) sent.delete(key);
  const last = sent.get(msg);
  if (last !== undefined && now - last <= DEDUPESPAN) return false;
  sent.set(msg, now);
  return true;
}

/** Wire/install half. No-op unless `VITE_ERROR_BEACON_URL` is set in production. */
export function installErrorBeacon(): void {
  if (import.meta.env.DEV || !RTDB) return; // dev, emulator, and default OSS builds stay local
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;

  const sent = new Map<string, number>();
  let reporting = false; // a failing beacon must not beacon itself

  const report = (input: BeaconInput): void => {
    if (reporting) return;
    reporting = true;
    void (async () => {
      try {
        const payload = toBeaconPayload({ url: window.location.href, ...input });
        if (!shouldSend(sent, payload.msg, Date.now())) return;
        const user = auth().currentUser;
        if (!user) return; // signed-out crashes go nowhere
        const token = await user.getIdToken(); // SDK-cached when fresh
        const res = await fetch(
          `${RTDB}/errors/${APP}/${user.uid}.json?auth=${encodeURIComponent(token)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true,
          },
        );
        if (!res.ok) log.warn('error beacon rejected', { status: res.status });
      } catch (err: unknown) {
        log.debug('error beacon failed', { err }); // best-effort by design
      } finally {
        reporting = false;
      }
    })();
  };

  window.addEventListener('error', (ev) => {
    const input: BeaconInput = {
      msg: ev.message || 'unknown error',
      line: ev.lineno,
      col: ev.colno,
    };
    if (ev.filename) input.src = ev.filename;
    if (ev.error instanceof Error && ev.error.stack) input.stack = ev.error.stack;
    report(input);
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const r: unknown = ev.reason;
    const input: BeaconInput = { msg: r instanceof Error ? r.message : String(r) };
    if (r instanceof Error && r.stack) input.stack = r.stack;
    report(input);
  });
}
