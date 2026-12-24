import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, LogIn, RefreshCw, Settings2, Zap } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import {
  accountQuotaPercent,
  formatCompactTokens,
  formatResetCountdown,
  formatUsd,
  quotaBarTone,
} from '@/features/assistant/quotaFormat';
import {
  assistantBridge,
  type AiAccountProvider,
  type AiAccountsSnapshot,
} from '@/core/desktop/aiBridge';
import { cx } from '@/core/utils/cx';
import { useUi } from '@/core/state/ui';
import { serializeOAuthRequest } from '@/features/assistant/core/oauthQueue';

const DISPLAY_PROVIDERS: { id: AiAccountProvider; label: string }[] = [
  { id: 'anthropic', label: 'Claude' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'openai', label: 'OpenAI' },
];

export function QuotaStatusPill() {
  const [snap, setSnap] = useState<AiAccountsSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const requestRef = useRef<Promise<void> | null>(null);
  const openSettings = useUi((s) => s.openSettings);

  const refresh = useCallback((): Promise<void> => {
    if (!mountedRef.current || document.hidden) return Promise.resolve();
    if (requestRef.current) return requestRef.current;
    const request: Promise<void> = assistantBridge()
      .accounts()
      .then((next) => {
        if (mountedRef.current && !document.hidden) setSnap(next);
      })
      .catch(() => undefined)
      .finally(() => {
        if (requestRef.current === request) requestRef.current = null;
      });
    requestRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let timer: number | null = null;
    let running = false;
    let stopped = false;
    const schedule = (): void => {
      if (!stopped && !running && !document.hidden && timer === null) {
        timer = window.setTimeout(poll, 30_000);
      }
    };
    const poll = (): void => {
      if (stopped || running || document.hidden) return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      running = true;
      void refresh().finally(() => {
        running = false;
        schedule();
      });
    };
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
      } else {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        poll();
      }
    };
    poll();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      mountedRef.current = false;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeByProv = DISPLAY_PROVIDERS.flatMap((prov) => {
    const active = snap?.accounts.find((a) => a.provider === prov.id && a.active);
    return active ? [{ prov, acct: active }] : [];
  });

  const handleSelect = (provider: AiAccountProvider, accountId: string): void => {
    void assistantBridge()
      .selectAccount(provider, accountId)
      .then((next) => { setSnap(next); })
      .catch(() => undefined);
  };

  const handleCheck = (accountId: string): void => {
    setCheckingId(accountId);
    void assistantBridge()
      .checkAccount(accountId)
      .then((next) => { setSnap(next); })
      .catch(() => undefined)
      .finally(() => { setCheckingId(null); });
  };

  const handleSignIn = (accountId: string): void => {
    void serializeOAuthRequest(() => assistantBridge().signInAccount(accountId))
      .then((res) => { setSnap(res.snapshot); })
      .catch(() => undefined);
  };

  const handleAgySelect = (accountId: string): void => {
    void serializeOAuthRequest(() => assistantBridge().antigravityAction('select', accountId))
      .then((res) => { setSnap(res.snapshot); })
      .catch(() => undefined);
  };

  const handleAgyUsage = (): void => {
    setCheckingId('antigravity');
    void serializeOAuthRequest(() => assistantBridge().antigravityAction('usage'))
      .then((res) => { setSnap(res.snapshot); })
      .catch(() => undefined)
      .finally(() => { setCheckingId(null); });
  };

  const activeAgy = snap?.antigravity.accounts.find((a) => a.active) ?? null;
  const agyPillPercent =
    activeAgy?.usage?.session?.usedPercent ?? activeAgy?.usage?.weekly?.usedPercent ?? null;

  return (
    <div ref={rootRef} className="relative flex items-center">
      <button
        type="button"
        title="Accounts & live quota usage"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void refresh();
        }}
        className={cx(
          'inline-flex h-5 items-center gap-2 rounded-xs px-1.5 text-[11px] transition-colors',
          open ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:bg-raised/70 hover:text-ink-hi',
        )}
      >
        {activeByProv.length === 0 && !activeAgy && !snap?.antigravity.currentAccount ? (
          <span className="inline-flex items-center gap-1 text-ink-faint">
            <Zap size={10} aria-hidden /> Accounts
          </span>
        ) : (
          <>
            {(activeAgy || snap?.antigravity.currentAccount) && (
              <span className="inline-flex items-center gap-1">
                <ProviderIcon provider="antigravity" size={11} />
                <span className="max-w-20 truncate">
                  {(activeAgy?.email ?? snap?.antigravity.currentAccount?.email ?? 'Antigravity').split('@')[0]}
                </span>
                {agyPillPercent !== null && (
                  <span
                    className={cx(
                      'tnum text-[10px]',
                      agyPillPercent >= 85 ? 'text-negative' : 'text-ink-faint',
                    )}
                  >
                    {String(agyPillPercent)}%
                  </span>
                )}
              </span>
            )}
            {activeByProv.map(({ prov, acct }) => {
              const quota = accountQuotaPercent(acct);
              return (
                <span key={prov.id} className="inline-flex items-center gap-1">
                  <ProviderIcon provider={prov.id} size={11} />
                  <span className="max-w-20 truncate">{acct.label}</span>
                  <span
                    className={cx(
                      'tnum text-[10px]',
                      acct.status === 'rate-limited'
                        ? 'text-warning'
                        : quota.percent !== null && quota.percent >= 85
                          ? 'text-negative'
                          : 'text-ink-faint',
                    )}
                  >
                    {quota.percent !== null ? `${String(quota.percent)}%` : quota.label}
                  </span>
                </span>
              );
            })}
          </>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Provider accounts and usage quotas"
          className="absolute bottom-full right-0 z-50 mb-1.5 w-84 overflow-hidden rounded-md border border-soft bg-base shadow-(--shadow-overlay)"
        >
          <div className="flex items-center justify-between border-b border-hair px-3 py-2">
            <div className="flex items-center gap-1.5">
              <Zap size={12} className="text-accent" aria-hidden />
              <span className="font-sans text-xs font-medium text-ink-hi">
                Accounts &amp; Quotas
              </span>
              {snap?.autoFailover && (
                <span className="rounded-xs bg-accent/15 px-1.5 py-0.5 font-sans text-[10px] text-accent">
                  Auto-failover
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Refresh usage"
                onClick={() => { void refresh(); }}
                className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
              >
                <RefreshCw size={11} aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openSettings();
                }}
                className="inline-flex items-center gap-1 rounded-xs px-1.5 py-1 font-sans text-[11px] text-ink-lo hover:bg-raised hover:text-ink-hi"
              >
                <Settings2 size={11} aria-hidden /> Manage
              </button>
            </div>
          </div>

          <div className="flex max-h-80 flex-col divide-y divide-hair overflow-y-auto font-sans">
            {snap?.antigravity &&
              (snap.antigravity.accounts.length > 0 || snap.antigravity.currentAccount) && (
                <div className="flex flex-col gap-1.5 p-2.5">
                  <div className="flex items-center justify-between text-[10px] text-ink-faint">
                    <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider text-ink-lo">
                      <ProviderIcon provider="antigravity" size={12} /> Antigravity (agy)
                    </span>
                    <button
                      type="button"
                      disabled={checkingId === 'antigravity'}
                      onClick={handleAgyUsage}
                      className="inline-flex items-center gap-1 text-ink-faint hover:text-ink-hi"
                    >
                      <RefreshCw
                        size={9}
                        className={cx(checkingId === 'antigravity' && 'animate-spin')}
                        aria-hidden
                      />
                      Quota
                    </button>
                  </div>
                  {snap.antigravity.accounts.map((acct) => {
                    const pct = acct.usage?.session?.usedPercent ?? acct.usage?.weekly?.usedPercent ?? null;
                    return (
                      <div
                        key={acct.id}
                        className={cx(
                          'flex flex-col gap-1 rounded-sm border p-2',
                          acct.active ? 'border-soft bg-raised/75' : 'border-hair bg-inset/60',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => { if (!acct.active) handleAgySelect(acct.id); }}
                          className="flex min-w-0 items-center justify-between gap-2 text-left"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={cx(
                                'size-1.5 shrink-0 rounded-full',
                                acct.active ? 'bg-positive' : 'bg-ink-faint/40',
                              )}
                            />
                            <span className="truncate text-xs font-medium text-ink-hi">
                              {acct.email ?? 'Google Account'}
                            </span>
                          </span>
                          {acct.active && <Check size={11} className="shrink-0 text-accent" aria-hidden />}
                        </button>
                        {pct !== null && (
                          <div className="flex items-center gap-2">
                            <div className="h-1 flex-1 overflow-hidden rounded-full bg-base">
                              <div
                                className={cx('h-full', quotaBarTone(pct))}
                                style={{ width: `${String(Math.max(2, pct))}%` }}
                              />
                            </div>
                            <span className="font-mono text-[10px] text-ink-lo tnum">
                              {acct.usage?.session?.usedPercent !== undefined && acct.usage.session.usedPercent !== null
                                ? `5h ${String(acct.usage.session.usedPercent)}%`
                                : ''}
                              {acct.usage?.weekly?.usedPercent !== undefined && acct.usage.weekly.usedPercent !== null
                                ? `${acct.usage.session ? ' · ' : ''}7d ${String(acct.usage.weekly.usedPercent)}%`
                                : ''}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {snap.antigravity.accounts.length === 0 && snap.antigravity.currentAccount && (
                    <div className="flex items-center justify-between rounded-sm border border-hair bg-inset/60 p-2 text-xs text-ink-hi">
                      <span className="truncate">{snap.antigravity.currentAccount.email ?? 'Native agy login'}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          openSettings();
                        }}
                        className="text-2xs text-accent hover:underline"
                      >
                        Save
                      </button>
                    </div>
                  )}
                </div>
              )}
            {DISPLAY_PROVIDERS.map((prov) => {
              const list = snap?.accounts.filter((a) => a.provider === prov.id) ?? [];
              const sysLogin =
                prov.id === 'anthropic'
                  ? snap?.systemCliLogins.claude
                  : prov.id === 'gemini'
                    ? snap?.systemCliLogins.gemini
                    : snap?.systemCliLogins.openai;
              if (list.length === 0 && !sysLogin) return null;

              return (
                <div key={prov.id} className="flex flex-col gap-1.5 p-2.5">
                  <div className="flex items-center justify-between text-[10px] text-ink-faint">
                    <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-wider text-ink-lo">
                      <ProviderIcon provider={prov.id} size={12} /> {prov.label}
                    </span>
                    {sysLogin && <span className="max-w-44 truncate">CLI: {sysLogin}</span>}
                  </div>
                  {list.map((acct) => {
                    const quota = accountQuotaPercent(acct);
                    const tokToday = acct.usage.inputTokensToday + acct.usage.outputTokensToday;
                    const reset = formatResetCountdown(acct.usage.cooldownUntil);
                    return (
                      <div
                        key={acct.id}
                        className={cx(
                          'flex flex-col gap-1 rounded-sm border p-2',
                          acct.active ? 'border-soft bg-raised/75' : 'border-hair bg-inset/60',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => { handleSelect(prov.id, acct.id); }}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <span
                              className={cx(
                                'size-1.5 shrink-0 rounded-full',
                                acct.status === 'rate-limited' || acct.status === 'needs-login'
                                  ? 'bg-warning'
                                  : acct.status === 'invalid'
                                    ? 'bg-negative'
                                    : 'bg-positive',
                              )}
                            />
                            <span className="truncate text-xs font-medium text-ink-hi">
                              {acct.label}
                            </span>
                            {acct.email && (
                              <span className="max-w-28 truncate font-mono text-[10px] text-ink-faint">
                                {acct.email}
                              </span>
                            )}
                            {acct.active && <Check size={11} className="shrink-0 text-accent" aria-hidden />}
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            {reset && (
                              <span className="font-mono text-[10px] text-warning">429 {reset}</span>
                            )}
                            {acct.kind === 'cli-profile' && !acct.signedIn && (
                              <button
                                type="button"
                                title="Sign in via browser OAuth"
                                onClick={() => { handleSignIn(acct.id); }}
                                className="inline-flex h-5 items-center gap-0.5 rounded-xs bg-accent/15 px-1.5 text-[10px] font-medium text-accent hover:bg-accent/25"
                              >
                                <LogIn size={9} aria-hidden /> Sign in
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={`Verify ${acct.label}`}
                              disabled={checkingId === acct.id}
                              onClick={() => { handleCheck(acct.id); }}
                              className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-base hover:text-ink-hi"
                            >
                              <RefreshCw
                                size={10}
                                className={cx(checkingId === acct.id && 'animate-spin')}
                                aria-hidden
                              />
                            </button>
                          </div>
                        </div>

                        {quota.percent !== null && (
                          <div className="flex items-center gap-2">
                            <div className="h-1 flex-1 overflow-hidden rounded-full bg-base">
                              <div
                                className={cx('h-full', quotaBarTone(quota.percent))}
                                style={{ width: `${String(Math.max(2, quota.percent))}%` }}
                              />
                            </div>
                            <span className="font-mono text-[10px] text-ink-lo tnum">
                              {quota.label}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between font-mono text-[10px] text-ink-faint tnum">
                          <span>5h: {formatCompactTokens(acct.usage.tokens5h)}</span>
                          <span>Today: {formatCompactTokens(tokToday)}</span>
                          <span>{formatUsd(acct.usage.cost7dUsd)} / 7d</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {(snap?.accounts.length ?? 0) === 0 &&
              (snap?.antigravity.accounts.length ?? 0) === 0 &&
              !snap?.antigravity.currentAccount && (
              <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
                <p className="text-xs text-ink-lo">No Claude or Gemini accounts added yet.</p>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    openSettings();
                  }}
                  className="rounded-sm bg-accent px-2.5 py-1 text-2xs font-medium text-void"
                >
                  Add accounts in Settings
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
