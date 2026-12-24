import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  KeyRound,
  Link2,
  LogIn,
  Plus,
  RefreshCw,
  Trash2,
  UserPlus,
  Zap,
} from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { SettingsGroup, SettingsRow } from '@/components/ui/SettingsGroup';
import {
  assistantBridge,
  bridgeError,
  type AiAccountKind,
  type AiAccountProvider,
  type AiAccountsSnapshot,
  type AiAntigravityAction,
  type AiProvider,
  type CliLoginSessionState,
} from '@/core/desktop/aiBridge';
import { cx } from '@/core/utils/cx';
import { AccountCardRow, ActiveCliLoginPanel } from './AccountCardRow';
import { serializeOAuthRequest } from './core/oauthQueue';
import { formatResetCountdown, isLoginRunning, quotaBarTone } from './quotaFormat';

const CLOUD_PROVIDERS: {
  id: AiAccountProvider;
  title: string;
  subtitle: string;
  oauthLabel: string;
  oauthHint: string;
  supportsCopyLink: boolean;
}[] = [
  {
    id: 'anthropic',
    title: 'Claude (Anthropic)',
    subtitle: 'Multiple Claude OAuth (CLI) accounts or Keychain API keys with live 5h/7d usage.',
    oauthLabel: 'Claude OAuth',
    oauthHint:
      'Runs `claude auth login --claudeai` in an isolated CLAUDE_CONFIG_DIR with macOS Keychain credentials & live 5h/7d quota.',
    supportsCopyLink: true,
  },
  {
    id: 'gemini',
    title: 'Google Gemini',
    subtitle: 'Multiple Gemini API keys (auto-failover) or Gemini CLI Google Auth profiles.',
    oauthLabel: 'Gemini CLI (gauth)',
    oauthHint:
      'Creates an isolated GEMINI_CLI_HOME profile configured for Google Account OAuth (gauth).',
    supportsCopyLink: false,
  },
  {
    id: 'openai',
    title: 'OpenAI / Codex',
    subtitle: 'Multiple OpenAI / ChatGPT OAuth (Codex CLI) accounts or OpenAI API keys.',
    oauthLabel: 'Codex OAuth',
    oauthHint:
      'Runs `codex login` in an isolated CODEX_HOME profile for ChatGPT Plus/Pro/Team sign-in.',
    supportsCopyLink: true,
  },
];

export function AccountsQuotaSection({
  saved,
  onChange,
}: {
  saved: Record<AiProvider, boolean>;
  onChange: () => void;
}) {
  const [snapshot, setSnapshot] = useState<AiAccountsSnapshot | null>(null);
  const [activeLogin, setActiveLogin] = useState<CliLoginSessionState | null>(null);
  const [addingProvider, setAddingProvider] = useState<AiAccountProvider | null>(null);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<AiAccountKind>('cli-profile');
  const [apiKey, setApiKey] = useState('');
  const [dailyCapMillions, setDailyCapMillions] = useState('');
  const [busy, setBusy] = useState(false);
  const [agyBusy, setAgyBusy] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(() => {
    void assistantBridge()
      .accounts()
      .then((next) => {
        setSnapshot(next);
        setActiveLogin(next.activeLogin);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    loadSnapshot();
  }, [loadSnapshot]);

  // Live poll while any in-app CLI OAuth sign-in is active (Claude, Antigravity, Codex, Gemini).
  const activeLoginPhase = activeLogin?.phase ?? null;
  useEffect(() => {
    if (!activeLoginPhase || !isLoginRunning({ phase: activeLoginPhase })) return;
    let alive = true;
    let timer: number | null = null;
    const poll = (): void => {
      void assistantBridge()
        .loginState()
        .then((res) => {
          if (!alive) return;
          setSnapshot(res.snapshot);
          setActiveLogin(res.login);
          if (res.login?.phase === 'signedIn') onChange();
        })
        .catch(() => undefined)
        .finally(() => {
          if (alive) timer = window.setTimeout(poll, 900);
        });
    };
    poll();
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [activeLogin?.flowId, activeLoginPhase, onChange]);

  const startAdd = (provider: AiAccountProvider, initialKind: AiAccountKind): void => {
    const count = snapshot?.accounts.filter((a) => a.provider === provider).length ?? 0;
    const defaultLabel =
      initialKind === 'cli-profile'
        ? provider === 'gemini'
          ? count === 0 ? 'Google Account' : `Google Account ${String(count + 1)}`
          : provider === 'anthropic'
            ? count === 0 ? 'Claude OAuth' : `Claude OAuth ${String(count + 1)}`
            : count === 0 ? 'Codex OAuth' : `Codex OAuth ${String(count + 1)}`
        : count === 0
          ? 'Primary API'
          : `API Key ${String(count + 1)}`;
    setAddingProvider(provider);
    setLabel(defaultLabel);
    setKind(initialKind);
    setApiKey('');
    setDailyCapMillions('');
    setError(null);
  };

  /** One-click Orca-style OAuth account creation + immediate in-app sign-in. */
  const handleQuickAddOAuth = async (
    provider: AiAccountProvider,
    copyLink = false,
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const count = snapshot?.accounts.filter((a) => a.provider === provider).length ?? 0;
      const autoLabel =
        provider === 'anthropic'
          ? count === 0 ? 'Claude OAuth' : `Claude OAuth ${String(count + 1)}`
          : provider === 'openai'
            ? count === 0 ? 'Codex OAuth' : `Codex OAuth ${String(count + 1)}`
            : count === 0 ? 'Google Auth' : `Google Auth ${String(count + 1)}`;
      const beforeIds = new Set(snapshot?.accounts.map((a) => a.id) ?? []);
      const next = await assistantBridge().saveAccount({
        provider,
        label: autoLabel,
        kind: 'cli-profile',
        setActive: true,
      });
      setSnapshot(next);
      onChange();
      const created = next.accounts.find((a) => !beforeIds.has(a.id));
      if (created) {
        const res = await serializeOAuthRequest(() => assistantBridge().signInAccount(created.id, { copyLink }));
        setSnapshot(res.snapshot);
        setActiveLogin(res.login);
      }
    } catch (err) {
      setError(bridgeError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (provider: AiAccountProvider, launchSignIn = false): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const capNum = Number.parseFloat(dailyCapMillions);
      const dailyTokenLimit =
        Number.isFinite(capNum) && capNum > 0 ? Math.round(capNum * 1_000_000) : null;
      const beforeIds = new Set(snapshot?.accounts.map((a) => a.id) ?? []);
      const next = await assistantBridge().saveAccount({
        provider,
        label: label.trim() || 'Account',
        kind,
        ...(kind === 'api-key' ? { apiKey: apiKey.trim() } : {}),
        dailyTokenLimit,
        setActive: true,
      });
      setSnapshot(next);
      setAddingProvider(null);
      setApiKey('');
      onChange();

      if (launchSignIn && kind === 'cli-profile') {
        const created = next.accounts.find((a) => !beforeIds.has(a.id));
        if (created) {
          const res = await serializeOAuthRequest(() => assistantBridge().signInAccount(created.id));
          setSnapshot(res.snapshot);
          setActiveLogin(res.login);
        }
      }
    } catch (err) {
      setError(bridgeError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSelect = async (provider: AiAccountProvider, accountId: string): Promise<void> => {
    setError(null);
    try {
      const next = await assistantBridge().selectAccount(provider, accountId);
      setSnapshot(next);
      onChange();
    } catch (err) {
      setError(bridgeError(err));
    }
  };

  const handleRemove = async (accountId: string): Promise<void> => {
    setError(null);
    try {
      const next = await assistantBridge().removeAccount(accountId);
      setSnapshot(next);
      onChange();
    } catch (err) {
      setError(bridgeError(err));
    }
  };

  const handleCheck = async (accountId: string): Promise<void> => {
    setCheckingId(accountId);
    setError(null);
    try {
      const next = await assistantBridge().checkAccount(accountId);
      setSnapshot(next);
    } catch (err) {
      setError(bridgeError(err));
    } finally {
      setCheckingId(null);
    }
  };

  const handleSignIn = async (accountId: string, copyLink = false): Promise<void> => {
    setError(null);
    try {
      const res = await serializeOAuthRequest(() => assistantBridge().signInAccount(accountId, { copyLink }));
      setSnapshot(res.snapshot);
      setActiveLogin(res.login);
    } catch (err) {
      setError(bridgeError(err));
    }
  };

  const handleAntigravityAction = async (
    action: AiAntigravityAction,
    arg?: string,
    copyLink = false,
  ): Promise<void> => {
    setAgyBusy(true);
    setError(null);
    try {
      const res = await serializeOAuthRequest(() => assistantBridge().antigravityAction(action, arg, { copyLink }));
      setSnapshot(res.snapshot);
      setActiveLogin(res.login);
      onChange();
    } catch (err) {
      setError(bridgeError(err));
    } finally {
      setAgyBusy(false);
    }
  };

  const handleSubmitLoginCode = async (flowId: string, code: string): Promise<void> => {
    const res = await serializeOAuthRequest(() => assistantBridge().submitLoginCode(flowId, code));
    setSnapshot(res.snapshot);
    setActiveLogin(res.login);
  };

  const handleCancelLogin = async (flowId: string): Promise<void> => {
    const res = await serializeOAuthRequest(() => assistantBridge().cancelLogin(flowId));
    setSnapshot(res.snapshot);
    setActiveLogin(res.login);
  };

  const handleToggleFailover = async (): Promise<void> => {
    if (!snapshot) return;
    try {
      const next = await assistantBridge().setAutoFailover(!snapshot.autoFailover);
      setSnapshot(next);
    } catch (err) {
      setError(bridgeError(err));
    }
  };

  const agy = snapshot?.antigravity;
  const agyLogin = activeLogin?.provider === 'antigravity' ? activeLogin : null;
  const agyRunning = isLoginRunning(agyLogin);

  return (
    <div className="flex flex-col gap-5">
      <SettingsGroup
        title="Accounts & Quota Failover"
        description="Orca-style in-app OAuth for Claude Code, Antigravity (agy), Codex & Gemini, plus Keychain API keys."
      >
        <SettingsRow
          label={
            <span className="inline-flex items-center gap-1.5">
              <Zap size={13} className="text-accent" aria-hidden /> Automatic 429 quota failover
            </span>
          }
          description="When the active Claude, Gemini, or OpenAI API account hits rate limits, switch to the next healthy account automatically."
          control={
            <button
              type="button"
              role="switch"
              aria-checked={snapshot?.autoFailover ?? true}
              onClick={() => { void handleToggleFailover(); }}
              className={cx(
                'inline-flex h-6 items-center rounded-sm border px-2.5 text-2xs font-medium transition-colors',
                (snapshot?.autoFailover ?? true)
                  ? 'border-accent/50 bg-accent/15 text-accent'
                  : 'border-hair bg-base text-ink-lo',
              )}
            >
              {(snapshot?.autoFailover ?? true) ? 'Enabled' : 'Off'}
            </button>
          }
        />
      </SettingsGroup>

      {error && !addingProvider && (
        <p role="alert" className="rounded-sm border border-negative/40 bg-negative/10 px-3 py-2 text-xs text-negative">
          {error}
        </p>
      )}

      {/* Orca-Style Antigravity (agy) Native Multi-Account Keychain Vault Section */}
      <SettingsGroup
        title="Antigravity CLI (agy)"
        description="Multiple Google accounts stored in an encrypted vault. Switching updates agy's native macOS Keychain login so Agent Studio and terminal agy stay in sync."
      >
        {agyLogin && (
          <ActiveCliLoginPanel
            login={agyLogin}
            onSubmitCode={handleSubmitLoginCode}
            onCancel={handleCancelLogin}
          />
        )}

        {agy?.error && (
          <SettingsRow>
            <p className="inline-flex items-center gap-1.5 text-2xs text-negative">
              <AlertTriangle size={12} aria-hidden /> {agy.error}
            </p>
          </SettingsRow>
        )}

        {/* Current native agy login when not yet saved in vault */}
        {agy?.currentAccount && !agy.activeAccountId && (
          <SettingsRow
            label={
              <span className="inline-flex items-center gap-2">
                <ProviderIcon provider="antigravity" size={14} />
                <span className="text-xs font-medium text-ink-hi">
                  {agy.currentAccount.email ?? 'Current native agy login'}
                </span>
                <span className="rounded-xs bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">
                  Unsaved
                </span>
              </span>
            }
            description="Currently signed in natively in macOS Keychain — save it to switch between multiple Google accounts."
            control={
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={agyBusy}
                  onClick={() => { void handleAntigravityAction('usage'); }}
                >
                  <RefreshCw size={11} className={cx(agyBusy && 'animate-spin')} aria-hidden /> Usage
                </Button>
                <Button
                  size="sm"
                  disabled={agyBusy}
                  onClick={() => { void handleAntigravityAction('saveCurrent'); }}
                >
                  Save account
                </Button>
              </div>
            }
          />
        )}

        {/* Saved Antigravity Google accounts */}
        {(agy?.accounts ?? []).map((acct) => {
          const sessReset = formatResetCountdown(acct.usage?.session?.resetsAt ?? null);
          const wkReset = formatResetCountdown(acct.usage?.weekly?.resetsAt ?? null);
          return (
            <SettingsRow key={acct.id}>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={agyBusy || acct.active}
                      onClick={() => { void handleAntigravityAction('select', acct.id); }}
                      className={cx(
                        'inline-flex h-6 items-center gap-1 rounded-xs border px-2 text-2xs font-medium transition-colors',
                        acct.active
                          ? 'border-accent/50 bg-accent/15 text-accent'
                          : 'border-hair bg-base text-ink-lo hover:border-soft hover:text-ink-hi',
                      )}
                    >
                      {acct.active && <Check size={10} aria-hidden />}
                      {acct.active ? 'Active' : 'Use'}
                    </button>
                    <ProviderIcon provider="antigravity" size={13} />
                    <span className="truncate text-xs font-medium text-ink-hi">
                      {acct.email ?? 'Saved Google account'}
                    </span>
                    <span className="rounded-xs border border-hair bg-base px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
                      Google OAuth
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {acct.active && (
                      <button
                        type="button"
                        title="Refresh live Antigravity quota (`agy -p /usage`)"
                        disabled={agyBusy}
                        onClick={() => { void handleAntigravityAction('usage'); }}
                        className="inline-flex h-6 items-center gap-1 rounded-xs border border-hair bg-base px-2 text-2xs text-ink-lo hover:border-soft hover:text-ink-hi disabled:opacity-50"
                      >
                        <RefreshCw size={10} className={cx(agyBusy && 'animate-spin')} aria-hidden />
                        <span>Quota</span>
                      </button>
                    )}
                    {!acct.active && (
                      <button
                        type="button"
                        title="Remove saved account snapshot"
                        aria-label={`Remove ${acct.email ?? 'Antigravity account'}`}
                        disabled={agyBusy}
                        onClick={() => { void handleAntigravityAction('remove', acct.id); }}
                        className="grid size-6 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-negative disabled:opacity-50"
                      >
                        <Trash2 size={11} aria-hidden />
                      </button>
                    )}
                  </div>
                </div>

                {acct.usage && (acct.usage.session || acct.usage.weekly) && (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {acct.usage.session?.usedPercent !== null &&
                      acct.usage.session?.usedPercent !== undefined && (
                        <div className="flex items-center gap-2">
                          <span className="w-12 shrink-0 font-mono text-[10px] text-ink-faint">5h sess</span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-base">
                            <div
                              className={cx('h-full transition-[width] duration-300', quotaBarTone(acct.usage.session.usedPercent))}
                              style={{ width: `${String(Math.max(2, acct.usage.session.usedPercent))}%` }}
                            />
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-ink-lo tnum">
                            {String(acct.usage.session.usedPercent)}%
                            {sessReset ? ` · ${sessReset}` : ''}
                          </span>
                        </div>
                      )}
                    {acct.usage.weekly?.usedPercent !== null &&
                      acct.usage.weekly?.usedPercent !== undefined && (
                        <div className="flex items-center gap-2">
                          <span className="w-12 shrink-0 font-mono text-[10px] text-ink-faint">Weekly</span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-base">
                            <div
                              className={cx('h-full transition-[width] duration-300', quotaBarTone(acct.usage.weekly.usedPercent))}
                              style={{ width: `${String(Math.max(2, acct.usage.weekly.usedPercent))}%` }}
                            />
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-ink-lo tnum">
                            {String(acct.usage.weekly.usedPercent)}%
                            {wkReset ? ` · ${wkReset}` : ''}
                          </span>
                        </div>
                      )}
                  </div>
                )}
              </div>
            </SettingsRow>
          );
        })}

        {/* Antigravity Sign-in / Add Google account footer */}
        <SettingsRow
          label={
            <span className="inline-flex items-center gap-2 text-ink-lo">
              <ProviderIcon provider="antigravity" size={13} />
              {!agy?.cliInstalled
                ? 'Antigravity CLI (`agy`) not found on PATH'
                : agy.accounts.length > 0
                  ? `${String(agy.accounts.length)} saved Google ${agy.accounts.length === 1 ? 'account' : 'accounts'}`
                  : 'Sign in with Google via `agy acp --login`'}
            </span>
          }
          control={
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                title="Generate Google sign-in link without opening default browser (great for another Chrome profile)"
                disabled={!agy?.cliInstalled || agyBusy || agyRunning}
                onClick={() => { void handleAntigravityAction('addAccount', undefined, true); }}
              >
                <Link2 size={11} aria-hidden /> Copy link
              </Button>
              <Button
                size="sm"
                disabled={!agy?.cliInstalled || agyBusy || agyRunning}
                onClick={() => { void handleAntigravityAction(agy?.currentAccount ? 'addAccount' : 'signIn'); }}
              >
                <UserPlus size={12} aria-hidden />
                {agy?.currentAccount ? 'Add Google account' : 'Sign in with Google'}
              </Button>
            </div>
          }
        />
      </SettingsGroup>

      {/* Claude, Google Gemini, OpenAI / Codex multi-account groups */}
      {CLOUD_PROVIDERS.map((prov) => {
        const list = snapshot?.accounts.filter((a) => a.provider === prov.id) ?? [];
        const providerLogin = activeLogin?.provider === prov.id ? activeLogin : null;
        const systemLogin =
          prov.id === 'anthropic'
            ? snapshot?.systemCliLogins.claude
            : prov.id === 'gemini'
              ? snapshot?.systemCliLogins.gemini
              : snapshot?.systemCliLogins.openai;

        return (
          <SettingsGroup
            key={prov.id}
            title={prov.title}
            description={
              systemLogin ? `${prov.subtitle} System CLI login: ${systemLogin}.` : prov.subtitle
            }
          >
            {providerLogin && (
              <ActiveCliLoginPanel
                login={providerLogin}
                onSubmitCode={handleSubmitLoginCode}
                onCancel={handleCancelLogin}
              />
            )}

            {list.map((acct) => (
              <AccountCardRow
                key={acct.id}
                account={acct}
                checking={checkingId === acct.id}
                signingIn={isLoginRunning(activeLogin) && activeLogin?.accountId === acct.id}
                supportsCopyLink={prov.supportsCopyLink}
                onSelect={() => { void handleSelect(prov.id, acct.id); }}
                onCheck={() => { void handleCheck(acct.id); }}
                onSignIn={() => { void handleSignIn(acct.id, false); }}
                onCopySignInLink={() => { void handleSignIn(acct.id, true); }}
                onRemove={() => { void handleRemove(acct.id); }}
              />
            ))}

            {addingProvider === prov.id ? (
              <SettingsRow>
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="text"
                      value={label}
                      aria-label="Account name"
                      placeholder="Account name (e.g. Personal, Work)"
                      className="min-w-0 flex-1"
                      onChange={(e) => { setLabel(e.target.value); }}
                    />
                    <div className="flex rounded-xs border border-hair bg-base p-0.5">
                      {(['cli-profile', 'api-key'] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => { setKind(k); }}
                          className={cx(
                            'rounded-xs px-2 py-1 text-2xs transition-colors',
                            kind === k ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
                          )}
                        >
                          {k === 'cli-profile' ? prov.oauthLabel : 'API Key'}
                        </button>
                      ))}
                    </div>
                  </div>

                  {kind === 'api-key' ? (
                    <div className="flex flex-wrap gap-2">
                      <Input
                        type="password"
                        value={apiKey}
                        aria-label={`${prov.title} API key`}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="Paste API key (stored in macOS Keychain)"
                        className="min-w-0 flex-1"
                        onChange={(e) => { setApiKey(e.target.value); }}
                      />
                      <Input
                        type="number"
                        min="0"
                        step="0.5"
                        value={dailyCapMillions}
                        aria-label="Optional daily token cap in millions"
                        placeholder="Daily M tok cap"
                        className="w-32"
                        onChange={(e) => { setDailyCapMillions(e.target.value); }}
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <p className="text-2xs text-ink-lo">{prov.oauthHint}</p>
                      <Input
                        type="number"
                        min="0"
                        step="0.5"
                        value={dailyCapMillions}
                        aria-label="Optional daily token cap in millions"
                        placeholder="Optional daily token cap (in millions)"
                        className="w-60"
                        onChange={(e) => { setDailyCapMillions(e.target.value); }}
                      />
                    </div>
                  )}

                  {error && <p className="text-2xs text-negative">{error}</p>}

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setAddingProvider(null);
                        setError(null);
                      }}
                    >
                      Cancel
                    </Button>
                    {kind === 'cli-profile' ? (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => { void handleSave(prov.id, true); }}
                      >
                        <LogIn size={12} aria-hidden />
                        {busy ? 'Starting…' : 'Sign in in Browser'}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={busy || !apiKey.trim()}
                        onClick={() => { void handleSave(prov.id, false); }}
                      >
                        <KeyRound size={12} aria-hidden />
                        {busy ? 'Saving…' : 'Save API key'}
                      </Button>
                    )}
                  </div>
                </div>
              </SettingsRow>
            ) : (
              <SettingsRow
                label={
                  <span className="inline-flex items-center gap-2 text-ink-lo">
                    <ProviderIcon provider={prov.id} size={13} />
                    {list.length === 0 ? `No ${prov.title} accounts yet` : `${String(list.length)} saved`}
                  </span>
                }
                control={
                  <div className="flex flex-wrap items-center gap-1.5">
                    {prov.supportsCopyLink && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Add OAuth account by copying sign-in link (use another browser profile / Incognito)"
                        disabled={busy || isLoginRunning(activeLogin)}
                        onClick={() => { void handleQuickAddOAuth(prov.id, true); }}
                      >
                        <Link2 size={11} aria-hidden /> Copy link
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || isLoginRunning(activeLogin)}
                      onClick={() => { void handleQuickAddOAuth(prov.id, false); }}
                    >
                      <LogIn size={11} aria-hidden /> + {prov.oauthLabel}
                    </Button>
                    <Button size="sm" onClick={() => { startAdd(prov.id, 'api-key'); }}>
                      <Plus size={12} aria-hidden /> API Key
                    </Button>
                  </div>
                }
              />
            )}
          </SettingsGroup>
        );
      })}

      <SettingsGroup title="Local CLI" description="Local CLI sign-in detected automatically on PATH.">
        <SettingsRow
          label={
            <span className="inline-flex items-center gap-2">
              <ProviderIcon provider="kimi" size={14} /> Kimi Code CLI
            </span>
          }
          description={
            saved.kimi
              ? 'Installed and signed in locally. No API key stored in Brain.'
              : 'Not found. Install Kimi Code CLI and restart Brain.'
          }
          control={
            <span className="inline-flex items-center gap-1.5 text-2xs text-ink-faint">
              <span className={saved.kimi ? 'size-1.5 rounded-full bg-positive' : 'size-1.5 rounded-full bg-ink-faint/40'} />
              {saved.kimi ? 'Ready' : 'Not installed'}
            </span>
          }
        />
      </SettingsGroup>
    </div>
  );
}
