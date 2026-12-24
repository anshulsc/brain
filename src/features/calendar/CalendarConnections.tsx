import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarCheck, Cloud, KeyRound, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/Field';
import { calendarBridge, calendarError, readCalendarStatus, type CalendarStatus } from '@/core/desktop/calendarBridge';

export function CalendarConnections({ compact = false, onChange }: { compact?: boolean; onChange?: () => void }) {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState<'google' | 'apple' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const refresh = useCallback(() => {
    void calendarBridge().status().then((value) => {
      if (mountedRef.current) setStatus(readCalendarStatus(value));
    }).catch((reason: unknown) => {
      if (mountedRef.current) setError(calendarError(reason));
    });
  }, []);
  useEffect(refresh, [refresh]);

  const run = async (provider: 'google' | 'apple', action: () => Promise<CalendarStatus>): Promise<void> => {
    setBusy(provider);
    setError(null);
    try {
      const next = await action();
      if (!mountedRef.current) return;
      setStatus(readCalendarStatus(next));
      setClientId('');
      setClientSecret('');
      onChange?.();
    } catch (reason) {
      if (mountedRef.current) setError(calendarError(reason));
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  if (!status) return <p className="text-xs text-ink-faint">Reading calendar connection status…</p>;
  return (
    <div className="flex flex-col gap-5">
      {!compact && <div className="flex gap-3 rounded-sm bg-inset p-3 text-xs leading-relaxed text-ink-lo">
        <ShieldCheck size={17} className="mt-0.5 shrink-0 text-positive" aria-hidden />
        <p>Calendar data stays between this Mac and the provider you choose. Writes always wait for your review. Google tokens and the client secret are Keychain-encrypted; the client ID is a public identifier.</p>
      </div>}
      <section aria-label="Apple Calendar connection" className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex gap-2.5"><CalendarCheck size={17} className="mt-0.5 text-accent" aria-hidden /><div><h4 className="text-sm text-ink-hi">Apple Calendar</h4><p className="mt-1 text-xs text-ink-lo">{status.apple.detail}</p></div></div>
          {status.apple.state === 'connected' && <span className="text-xs text-positive">Connected</span>}
        </div>
        {status.apple.state !== 'connected' && <p className="text-xs text-ink-faint">This also brings in Google, Outlook and other accounts you already added to the Mac’s Calendar app.</p>}
        <div><Button size="sm" variant={status.apple.state === 'connected' ? 'quiet' : 'accent'} disabled={busy !== null} onClick={() => { void run('apple', () => calendarBridge().requestApple()); }}>{busy === 'apple' ? 'Requesting access…' : status.apple.state === 'connected' ? 'Check calendar access' : 'Allow Apple Calendar access'}</Button></div>
      </section>
      <section aria-label="Google Calendar connection" className="flex flex-col gap-3 border-t border-hair pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex gap-2.5"><Cloud size={17} className="mt-0.5 text-accent" aria-hidden /><div><h4 className="text-sm text-ink-hi">Google Calendar</h4><p className="mt-1 text-xs text-ink-lo">{status.google.detail}</p></div></div>
          {status.google.state === 'connected' && <span className="text-xs text-positive">Connected</span>}
        </div>
        {status.google.state === 'connected' ? (
          <div><Button size="sm" disabled={busy !== null} onClick={() => { void run('google', () => calendarBridge().disconnectGoogle()); }}>Disconnect Google</Button></div>
        ) : (<>
          <Field label="Desktop OAuth client ID" hint="From Google Cloud → APIs & Services → Credentials → OAuth client → Desktop app. Also enable the Google Calendar API.">
            {(field) => <Input {...field} value={clientId} autoComplete="off" placeholder="….apps.googleusercontent.com" onChange={(event) => { setClientId(event.target.value); }} />}
          </Field>
          <Field label="Client secret" hint="Shown beside the client ID. Google usually refuses a Desktop client without it.">
            {(field) => <Input {...field} type="password" value={clientSecret} autoComplete="off" onChange={(event) => { setClientSecret(event.target.value); }} />}
          </Field>
          <div><Button size="sm" disabled={busy !== null || !clientId.trim()} onClick={() => { void run('google', () => calendarBridge().connectGoogle({ clientId, clientSecret })); }}><KeyRound size={14} aria-hidden />{busy === 'google' ? 'Opening Google…' : 'Connect Google Calendar'}</Button></div>
        </>)}
      </section>
      {error && <p role="alert" className="text-xs text-negative">{error}</p>}
    </div>
  );
}
