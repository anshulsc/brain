import { useEffect, useMemo, useState } from 'react';
import { Check, KeyRound, Loader2, RefreshCw, Search, Settings2, Sparkles } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import { Dialog } from '@/components/ui/Dialog';
import {
  AI_PROVIDERS,
  AI_PROVIDER_LABEL,
  AI_THINKING,
  assistantBridge,
  bridgeError,
  latestFlash,
  type AiAccountProvider,
  type AiAccountsSnapshot,
  type AiProvider,
  type AiThinking,
} from '@/core/desktop/aiBridge';
import { useAssistantStore } from '@/features/assistant/core/store';
import { cx } from '@/core/utils/cx';
import { accountQuotaPercent, formatCompactTokens, formatUsd } from './quotaFormat';

interface Props {
  open: boolean;
  saved: Record<AiProvider, boolean>;
  onClose: () => void;
  onOpenSettings: () => void;
}

const SHORT_LABEL: Record<AiProvider, string> = {
  anthropic: 'Claude',
  gemini: 'Gemini',
  kimi: 'Kimi',
  openai: 'OpenAI',
};

const THINKING_LABEL: Record<AiThinking, string> = {
  default: 'Auto',
  low: 'Low',
  medium: 'Med',
  high: 'High',
};

function modelBadge(id: string): string | null {
  if (/thinking|reason/i.test(id) || /^o[34]/.test(id)) return 'Reasoning';
  if (/flash-lite/i.test(id)) return 'Lite';
  if (/flash/i.test(id)) return 'Fast';
  if (/opus|pro|gpt-5|k2\.5/i.test(id)) return 'Flagship';
  if (/sonnet|codex/i.test(id)) return 'Balanced';
  if (/haiku/i.test(id)) return 'Light';
  return null;
}

export function ModelPickerDialog({ open, saved, onClose, onOpenSettings }: Props) {
  const currentProvider = useAssistantStore((s) => s.provider);
  const currentModels = useAssistantStore((s) => s.models);
  const thinking = useAssistantStore((s) => s.thinking);
  const choose = useAssistantStore((s) => s.choose);
  const setThinking = useAssistantStore((s) => s.setThinking);

  const [tab, setTab] = useState<AiProvider>(currentProvider);
  const [query, setQuery] = useState('');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [accountsSnap, setAccountsSnap] = useState<AiAccountsSnapshot | null>(null);
  const [state, setState] = useState<{
    provider: AiProvider;
    ids: string[];
    loading: boolean;
    error: string | null;
  }>({ provider: currentProvider, ids: [], loading: false, error: null });

  const tabReady = saved[tab];

  useEffect(() => {
    if (!open) return;
    let live = true;
    void assistantBridge()
      .accounts()
      .then((snap) => { if (live) setAccountsSnap(snap); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [open, refreshNonce]);

  const tabAccounts = useMemo(() => {
    if (tab === 'kimi' || !accountsSnap) return [];
    return accountsSnap.accounts.filter((a) => a.provider === tab);
  }, [accountsSnap, tab]);

  const switchAccount = (provider: AiAccountProvider, accountId: string): void => {
    void assistantBridge()
      .selectAccount(provider, accountId)
      .then((next) => {
        setAccountsSnap(next);
        setRefreshNonce((n) => n + 1);
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    if (!open || !tabReady) return;
    let active = true;
    const load = async (): Promise<void> => {
      setState({ provider: tab, ids: [], loading: true, error: null });
      try {
        const ids = await assistantBridge().models(tab);
        if (!active) return;
        setState({ provider: tab, ids, loading: false, error: null });
        if (tab === 'gemini' && !useAssistantStore.getState().models.gemini) {
          const flash = latestFlash(ids);
          if (flash) choose('gemini', flash);
        }
      } catch (err) {
        if (active) setState({ provider: tab, ids: [], loading: false, error: bridgeError(err) });
      }
    };
    void load();
    return () => { active = false; };
  }, [open, tab, tabReady, refreshNonce, choose]);

  const activeModel = currentModels[tab];
  const allModels = useMemo(() => {
    const listed = state.provider === tab ? state.ids : [];
    return [...new Set([...(activeModel ? [activeModel] : []), ...listed])];
  }, [activeModel, state.ids, state.provider, tab]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? allModels.filter((id) => id.toLowerCase().includes(q)) : allModels;
  }, [allModels, query]);

  const pickModel = (modelId: string): void => {
    choose(tab, modelId);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Select provider and model"
      heading={
        <span className="flex items-center gap-2 text-xs font-medium text-ink-hi">
          <Sparkles size={14} className="text-accent" aria-hidden />
          <span>Model &amp; Provider</span>
        </span>
      }
      headerExtra={
        <button
          type="button"
          onClick={() => { onClose(); onOpenSettings(); }}
          className="inline-flex items-center gap-1 rounded-xs px-2 py-1 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
        >
          <Settings2 size={12} aria-hidden /> Keys &amp; Settings
        </button>
      }
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-2xs text-ink-faint">Thinking</span>
            <div className="glide relative flex rounded-xs border border-hair bg-inset p-0.5" role="group" aria-label="Thinking depth">
              {AI_THINKING.map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={thinking === level}
                  disabled={tab === 'kimi'}
                  onClick={() => { setThinking(level); }}
                  className={cx(
                    'rounded-xs px-2 py-0.5 text-2xs transition-colors disabled:opacity-40',
                    thinking === level ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
                  )}
                >
                  {THINKING_LABEL[level]}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm px-2.5 py-1 text-xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {/* Provider strip with crisp brand icons */}
        <div role="tablist" aria-label="AI providers" className="grid grid-cols-4 gap-1.5">
          {AI_PROVIDERS.map((id) => {
            const active = tab === id;
            const ready = saved[id];
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => { setTab(id); setQuery(''); }}
                className={cx(
                  'flex items-center justify-center gap-1.5 rounded-sm border px-2 py-2 text-xs transition-colors',
                  active
                    ? 'border-soft bg-raised text-ink-hi'
                    : 'border-hair bg-inset/60 text-ink-lo hover:bg-raised/60 hover:text-ink-hi',
                )}
              >
                <ProviderIcon provider={id} size={14} />
                <span className="truncate font-medium">{SHORT_LABEL[id]}</span>
                <span
                  aria-label={ready ? 'Ready' : 'Key not set'}
                  className={cx('size-1.5 shrink-0 rounded-full', ready ? 'bg-positive' : 'bg-ink-faint/40')}
                />
              </button>
            );
          })}
        </div>

        {/* Multi-account switcher & live quota bar for Claude / Gemini / OpenAI */}
        {tab !== 'kimi' && tabAccounts.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-sm border border-hair bg-inset/50 px-2.5 py-2">
            <div className="flex items-center justify-between text-[10px] text-ink-faint">
              <span className="font-medium uppercase tracking-wider">
                {SHORT_LABEL[tab]} Accounts ({String(tabAccounts.length)})
              </span>
              <button
                type="button"
                onClick={() => { onClose(); onOpenSettings(); }}
                className="text-ink-lo hover:text-ink-hi"
              >
                + Manage accounts &amp; quotas
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tabAccounts.map((acct) => {
                const quota = accountQuotaPercent(acct);
                const tok = acct.usage.inputTokensToday + acct.usage.outputTokensToday;
                return (
                  <button
                    key={acct.id}
                    type="button"
                    onClick={() => { switchAccount(tab, acct.id); }}
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-xs border px-2 py-1 text-2xs transition-colors',
                      acct.active
                        ? 'border-accent/50 bg-raised text-ink-hi'
                        : 'border-hair bg-base text-ink-lo hover:border-soft hover:text-ink-hi',
                    )}
                  >
                    <span
                      className={cx(
                        'size-1.5 rounded-full',
                        acct.status === 'rate-limited'
                          ? 'bg-warning'
                          : acct.status === 'invalid'
                            ? 'bg-negative'
                            : 'bg-positive',
                      )}
                    />
                    <span className="font-medium">{acct.label}</span>
                    <span className="font-mono text-[10px] text-ink-faint tnum">
                      {quota.percent !== null
                        ? `${String(quota.percent)}%`
                        : `${formatCompactTokens(tok)} · ${formatUsd(acct.usage.costTodayUsd)}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Search + dynamic refresh */}
        {tabReady ? (
          <>
            <div className="flex items-center gap-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-sm border border-hair bg-inset px-2.5 py-1.5 focus-within:border-soft">
                <Search size={13} className="shrink-0 text-ink-faint" aria-hidden />
                <input
                  type="text"
                  data-autofocus
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); }}
                  placeholder={`Search ${AI_PROVIDER_LABEL[tab]} models…`}
                  className="min-w-0 flex-1 bg-transparent text-xs text-ink-hi placeholder:text-ink-faint focus:outline-none"
                />
              </div>
              <button
                type="button"
                title="Fetch latest models from provider"
                aria-label="Refresh model list"
                disabled={state.loading}
                onClick={() => { setRefreshNonce((n) => n + 1); }}
                className="grid size-8 shrink-0 place-items-center rounded-sm border border-hair text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-50"
              >
                <RefreshCw size={13} className={cx(state.loading && 'animate-spin')} aria-hidden />
              </button>
            </div>

            {state.error && (
              <p role="alert" className="rounded-sm border border-negative/40 bg-negative/10 px-2.5 py-1.5 text-2xs text-negative">
                {state.error}
              </p>
            )}

            <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-sm border border-hair bg-inset/50 p-1">
              {state.loading && filtered.length === 0 ? (
                <li className="flex items-center justify-center gap-2 py-8 text-xs text-ink-lo">
                  <Loader2 size={14} className="animate-spin text-accent" aria-hidden />
                  Fetching live models from {SHORT_LABEL[tab]}…
                </li>
              ) : filtered.length === 0 ? (
                <li className="px-3 py-6 text-center text-xs text-ink-faint">
                  No matching models.
                </li>
              ) : (
                filtered.map((id) => {
                  const selected = currentProvider === tab && activeModel === id;
                  const tag = modelBadge(id);
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        data-current={selected ? 'true' : undefined}
                        onClick={() => { pickModel(id); }}
                        className={cx(
                          'flex w-full items-center justify-between gap-2 rounded-xs px-2.5 py-2 text-left transition-colors',
                          selected
                            ? 'bg-raised text-ink-hi'
                            : 'text-ink hover:bg-raised/60 hover:text-ink-hi',
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ProviderIcon provider={tab} size={13} className="opacity-85" />
                          <span className="truncate font-mono text-xs">{id}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {tag && (
                            <span className="rounded-xs border border-hair bg-base px-1.5 py-0.5 text-[10px] text-ink-lo">
                              {tag}
                            </span>
                          )}
                          {selected && <Check size={13} className="text-accent" aria-hidden />}
                        </span>
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
            <p className="text-2xs text-ink-faint">
              {tab === 'kimi'
                ? 'Uses your local Kimi Code CLI sign-in.'
                : `Live dynamic list from ${AI_PROVIDER_LABEL[tab]} (${String(allModels.length)} available). Switching providers starts a fresh thread.`}
            </p>
          </>
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-md border border-hair bg-inset/60 px-4 py-7 text-center">
            <ProviderIcon provider={tab} size={22} />
            <div className="flex flex-col gap-1">
              <p className="text-xs font-medium text-ink-hi">
                {tab === 'kimi' ? 'Kimi Code CLI not found' : `${AI_PROVIDER_LABEL[tab]} API key not saved`}
              </p>
              <p className="text-2xs text-ink-lo">
                {tab === 'kimi'
                  ? 'Install Kimi Code CLI and run `kimi login` in Terminal, then restart Brain.'
                  : 'Save your API key in Keychain-backed settings to load live models.'}
              </p>
            </div>
            {tab !== 'kimi' && (
              <button
                type="button"
                onClick={() => { onClose(); onOpenSettings(); }}
                className="inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-xs font-medium text-void hover:bg-accent/90"
              >
                <KeyRound size={12} aria-hidden /> Add {SHORT_LABEL[tab]} key
              </button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
