import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  LogIn,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { SettingsRow } from '@/components/ui/SettingsGroup';
import {
  bridgeError,
  type AiAccountSummary,
  type CliLoginSessionState,
} from '@/core/desktop/aiBridge';
import { cx } from '@/core/utils/cx';
import {
  accountQuotaPercent,
  formatCompactTokens,
  formatResetCountdown,
  formatUsd,
  isLoginRunning,
  quotaBarTone,
} from './quotaFormat';

/** Inline OAuth flow panel for Claude/Codex browser OAuth + Antigravity code-paste flow. */
export function ActiveCliLoginPanel({
  login,
  onSubmitCode,
  onCancel,
}: {
  login: CliLoginSessionState;
  onSubmitCode: (flowId: string, code: string) => Promise<void>;
  onCancel: (flowId: string) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  const running = isLoginRunning(login);
  const statusText =
    login.phase === 'starting'
      ? login.provider === 'antigravity'
        ? 'Starting Antigravity (`agy acp --login`)…'
        : login.provider === 'anthropic'
          ? 'Starting Claude Code OAuth (`claude auth login --claudeai`)…'
          : 'Starting CLI OAuth sign-in…'
      : login.phase === 'waiting'
        ? login.needsCode
          ? 'Sign in with Google in your browser, then paste the code or callback URL below.'
          : login.url
            ? 'Finish signing in in your browser — Brain will verify automatically.'
            : 'Complete sign-in in the opened window — Brain is watching for completion.'
        : login.phase === 'verifying'
          ? 'Verifying credentials and saving account…'
          : login.phase === 'signedIn'
            ? 'Signed in and saved!'
            : login.phase === 'cancelled'
              ? 'Sign-in cancelled.'
              : login.error ?? 'Sign-in failed.';

  const copyLink = (): void => {
    if (!login.url) return;
    void navigator.clipboard.writeText(login.url).then(() => {
      setCopiedUrl(true);
      window.setTimeout(() => { setCopiedUrl(false); }, 1800);
    }).catch(() => undefined);
  };

  const handleSubmit = async (e: React.SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (!code.trim() || submitting) return;
    setSubmitting(true);
    setLocalErr(null);
    try {
      await onSubmitCode(login.flowId, code.trim());
      setCode('');
    } catch (err) {
      setLocalErr(bridgeError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SettingsRow>
      <div
        className={cx(
          'flex flex-col gap-2.5 rounded-sm border p-2.5',
          login.phase === 'failed'
            ? 'border-negative/40 bg-negative/10'
            : login.phase === 'signedIn'
              ? 'border-positive/40 bg-positive/10'
              : 'border-accent/40 bg-accent/8',
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs text-ink-hi">
            {running ? (
              <Loader2 size={13} className="shrink-0 animate-spin text-accent" aria-hidden />
            ) : login.phase === 'signedIn' ? (
              <Check size={13} className="shrink-0 text-positive" aria-hidden />
            ) : (
              <AlertTriangle size={13} className="shrink-0 text-negative" aria-hidden />
            )}
            <span className="font-medium">{statusText}</span>
          </div>
          {running && (
            <button
              type="button"
              title="Cancel sign-in"
              aria-label="Cancel sign-in"
              onClick={() => { void onCancel(login.flowId); }}
              className="grid size-6 shrink-0 place-items-center rounded-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
            >
              <X size={12} aria-hidden />
            </button>
          )}
        </div>

        {login.needsCode && (login.phase === 'waiting' || login.phase === 'verifying') && (
          <form onSubmit={(e) => { void handleSubmit(e); }} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Input
                type="text"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={code}
                disabled={submitting || login.phase === 'verifying'}
                aria-label="Google auth code or callback URL"
                placeholder="Paste the code Google shows (or https://antigravity.google/oauth-callback?...)"
                className="min-w-0 flex-1 font-mono text-2xs"
                onChange={(e) => { setCode(e.target.value); setLocalErr(null); }}
              />
              <Button
                type="submit"
                size="sm"
                disabled={submitting || login.phase === 'verifying' || !code.trim()}
              >
                {login.phase === 'verifying' || submitting ? 'Verifying…' : 'Continue'}
              </Button>
            </div>
            {localErr && <p role="alert" className="text-2xs text-negative">{localErr}</p>}
          </form>
        )}

        {login.url && running && (
          <div className="flex flex-wrap items-center gap-2 text-2xs text-ink-lo">
            <span>Browser didn&apos;t open, or signing into a second account?</span>
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-2 py-0.5 font-medium text-ink-hi hover:border-soft"
            >
              {copiedUrl ? <Check size={10} className="text-positive" aria-hidden /> : <Copy size={10} aria-hidden />}
              {copiedUrl ? 'Copied sign-in link' : 'Copy sign-in link'}
            </button>
            <a
              href={login.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              Open in browser <ExternalLink size={10} aria-hidden />
            </a>
          </div>
        )}
      </div>
    </SettingsRow>
  );
}

export function AccountCardRow({
  account,
  checking,
  signingIn,
  supportsCopyLink,
  onSelect,
  onCheck,
  onSignIn,
  onCopySignInLink,
  onRemove,
}: {
  account: AiAccountSummary;
  checking: boolean;
  signingIn: boolean;
  supportsCopyLink: boolean;
  onSelect: () => void;
  onCheck: () => void;
  onSignIn: () => void;
  onCopySignInLink: () => void;
  onRemove: () => void;
}) {
  const quota = accountQuotaPercent(account);
  const tokensToday = account.usage.inputTokensToday + account.usage.outputTokensToday;
  const resetCountdown = formatResetCountdown(account.usage.cooldownUntil);
  const sessionReset = formatResetCountdown(account.usage.oauthSession?.resetsAt ?? null);
  const weeklyReset = formatResetCountdown(account.usage.oauthWeekly?.resetsAt ?? null);

  return (
    <SettingsRow>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onSelect}
              className={cx(
                'inline-flex h-6 items-center gap-1 rounded-xs border px-2 text-2xs font-medium transition-colors',
                account.active
                  ? 'border-accent/50 bg-accent/15 text-accent'
                  : 'border-hair bg-base text-ink-lo hover:border-soft hover:text-ink-hi',
              )}
            >
              {account.active && <Check size={10} aria-hidden />}
              {account.active ? 'Active' : 'Use'}
            </button>
            <span className="truncate text-xs font-medium text-ink-hi">{account.label}</span>
            {account.kind === 'cli-profile' ? (
              <span className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-1.5 py-0.5 font-mono text-[10px] text-ink-lo">
                <Terminal size={9} aria-hidden />
                {account.email ?? (account.planLabel ?? 'OAuth CLI')}
              </span>
            ) : (
              account.keyHint && (
                <span className="font-mono text-[10px] text-ink-faint">{account.keyHint}</span>
              )
            )}
            {account.kind === 'cli-profile' && account.email && account.planLabel && (
              <span className="hidden rounded-xs bg-base px-1.5 py-0.5 text-[10px] text-ink-faint sm:inline">
                {account.planLabel}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <span
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-[10px]',
                account.status === 'rate-limited' || account.status === 'needs-login'
                  ? 'bg-warning/15 text-warning'
                  : account.status === 'invalid'
                    ? 'bg-negative/15 text-negative'
                    : 'text-ink-faint',
              )}
            >
              <span
                className={cx(
                  'size-1.5 rounded-full',
                  account.status === 'rate-limited' || account.status === 'needs-login'
                    ? 'bg-warning'
                    : account.status === 'invalid'
                      ? 'bg-negative'
                      : 'bg-positive',
                )}
              />
              {account.status === 'rate-limited'
                ? `Quota limit${resetCountdown ? ` · ${resetCountdown}` : ''}`
                : account.status === 'needs-login'
                  ? 'Needs sign-in'
                  : account.status === 'invalid'
                    ? 'Rejected'
                    : account.kind === 'cli-profile'
                      ? 'Signed in'
                      : account.modelCount !== null
                        ? `${String(account.modelCount)} models`
                        : 'Ready'}
            </span>

            {account.kind === 'cli-profile' && (
              <>
                <button
                  type="button"
                  title="Sign in via browser OAuth"
                  disabled={signingIn}
                  onClick={onSignIn}
                  className={cx(
                    'inline-flex h-6 items-center gap-1 rounded-xs border px-2 text-2xs font-medium transition-colors disabled:opacity-50',
                    account.signedIn
                      ? 'border-hair bg-base text-ink-lo hover:border-soft hover:text-ink-hi'
                      : 'border-accent/50 bg-accent/15 text-accent hover:bg-accent/25',
                  )}
                >
                  <LogIn size={10} aria-hidden />
                  <span>{account.signedIn ? 'Re-auth' : 'Sign in'}</span>
                </button>
                {supportsCopyLink && (
                  <button
                    type="button"
                    title="Copy OAuth link without opening default browser"
                    aria-label={`Copy sign-in link for ${account.label}`}
                    disabled={signingIn}
                    onClick={onCopySignInLink}
                    className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi disabled:opacity-50"
                  >
                    <Link2 size={11} aria-hidden />
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              title={
                account.kind === 'cli-profile'
                  ? 'Verify OAuth sign-in & fetch live usage quota'
                  : 'Verify key & refresh live quota headers'
              }
              aria-label={`Verify ${account.label}`}
              disabled={checking}
              onClick={onCheck}
              className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi disabled:opacity-50"
            >
              <RefreshCw size={11} className={cx(checking && 'animate-spin')} aria-hidden />
            </button>
            <button
              type="button"
              title="Remove account"
              aria-label={`Remove ${account.label}`}
              onClick={onRemove}
              className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-negative"
            >
              <Trash2 size={11} aria-hidden />
            </button>
          </div>
        </div>

        {(account.usage.oauthSession || account.usage.oauthWeekly) ? (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {account.usage.oauthSession?.usedPercent !== null &&
              account.usage.oauthSession?.usedPercent !== undefined && (
                <div className="flex items-center gap-2">
                  <span className="w-12 shrink-0 font-mono text-[10px] text-ink-faint">5h sess</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-base">
                    <div
                      className={cx('h-full transition-[width] duration-300', quotaBarTone(account.usage.oauthSession.usedPercent))}
                      style={{ width: `${String(Math.max(2, account.usage.oauthSession.usedPercent))}%` }}
                    />
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-ink-lo tnum">
                    {String(account.usage.oauthSession.usedPercent)}%
                    {sessionReset ? ` · ${sessionReset}` : ''}
                  </span>
                </div>
              )}
            {account.usage.oauthWeekly?.usedPercent !== null &&
              account.usage.oauthWeekly?.usedPercent !== undefined && (
                <div className="flex items-center gap-2">
                  <span className="w-12 shrink-0 font-mono text-[10px] text-ink-faint">7d week</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-base">
                    <div
                      className={cx('h-full transition-[width] duration-300', quotaBarTone(account.usage.oauthWeekly.usedPercent))}
                      style={{ width: `${String(Math.max(2, account.usage.oauthWeekly.usedPercent))}%` }}
                    />
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-ink-lo tnum">
                    {String(account.usage.oauthWeekly.usedPercent)}%
                    {weeklyReset ? ` · ${weeklyReset}` : ''}
                  </span>
                </div>
              )}
          </div>
        ) : quota.percent !== null ? (
          <div className="flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-base">
              <div
                className={cx('h-full transition-[width] duration-300', quotaBarTone(quota.percent))}
                style={{ width: `${String(Math.max(2, quota.percent))}%` }}
              />
            </div>
            <span className="shrink-0 font-mono text-[10px] text-ink-lo tnum">{quota.label}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-ink-faint tnum">
          <span>
            5h: <strong className="font-medium text-ink-lo">{formatCompactTokens(account.usage.tokens5h)}</strong>{' '}
            ({String(account.usage.requests5h)} req)
          </span>
          <span>
            Today:{' '}
            <strong className="font-medium text-ink-lo">{formatCompactTokens(tokensToday)}</strong> ·{' '}
            {formatUsd(account.usage.costTodayUsd)}
          </span>
          <span>
            7d:{' '}
            <strong className="font-medium text-ink-lo">{formatCompactTokens(account.usage.tokens7d)}</strong>{' '}
            · {formatUsd(account.usage.cost7dUsd)}
          </span>
          {account.usage.rateLimitRequests?.limit !== null &&
            account.usage.rateLimitRequests?.remaining !== null &&
            account.usage.rateLimitRequests && (
              <span>
                RPM: {String(account.usage.rateLimitRequests.remaining)}/{String(account.usage.rateLimitRequests.limit)}
              </span>
            )}
          {account.usage.rateLimitTokens?.limit !== null &&
            account.usage.rateLimitTokens?.remaining !== null &&
            account.usage.rateLimitTokens && (
              <span>
                TPM: {formatCompactTokens(account.usage.rateLimitTokens.remaining)}/
                {formatCompactTokens(account.usage.rateLimitTokens.limit)}
              </span>
            )}
        </div>

        {account.lastError && (
          <p className="inline-flex items-center gap-1.5 text-2xs text-negative">
            <AlertTriangle size={11} className="shrink-0" aria-hidden />
            <span className="truncate">{account.lastError}</span>
          </p>
        )}
      </div>
    </SettingsRow>
  );
}
