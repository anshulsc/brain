import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLAUDE_CONFLICTING_AUTH_ENV_VARS } from './cliLogin.js';
import type {
  AiAccountInput,
  AiAccountKind,
  AiAccountProvider,
  AiAccountsSnapshot,
  AiAccountStatus,
  AiAccountSummary,
  AiAccountUsageSummary,
  AiQuotaWindow,
  AntigravityAccountState,
  CliLoginSessionState,
} from '../../../../shared/ipc/ai.js';
import {
  buildCliSignInScript,
  detectSystemCliLogins,
  prepareCliProfileDir,
  readClaudeProfileIdentity,
  readCliProfileIdentity,
  readCodexProfileIdentity,
  readGeminiProfileIdentity,
  type CliProfileIdentity,
} from './cliProfiles.js';
import {
  estimateTokenCostUsd,
  extractRateLimitHeaders,
  extractResponseUsage,
  maskApiKey,
  parseQuotaCooldownMs,
  type RateLimitReading,
  type TokenUsageReading,
} from './quotaParsers.js';

export {
  buildCliSignInScript,
  estimateTokenCostUsd,
  extractRateLimitHeaders,
  extractResponseUsage,
  maskApiKey,
  parseQuotaCooldownMs,
  prepareCliProfileDir,
  readClaudeProfileIdentity,
  readCliProfileIdentity,
  readCodexProfileIdentity,
  readGeminiProfileIdentity,
  type CliProfileIdentity,
  type RateLimitReading,
  type TokenUsageReading,
};

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_USAGE_EVENTS = 2_000;

interface StoredAccount {
  id: string;
  provider: AiAccountProvider;
  label: string;
  kind: AiAccountKind;
  encryptedKey?: string;
  keyHint?: string;
  cliConfigDir?: string;
  cachedPlanLabel?: string | null;
  cachedSignedIn?: boolean;
  dailyTokenLimit?: number | null;
  lastError?: string | null;
  lastCheckedAt?: number | null;
  modelCount?: number | null;
  createdAt: number;
}

interface StoredAccountsFile {
  version: 1;
  accounts: StoredAccount[];
  activeByProvider: Partial<Record<AiAccountProvider, string>>;
  autoFailover: boolean;
}

interface UsageEventRecord {
  at: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number;
}

interface StoredAccountUsage {
  events: UsageEventRecord[];
  totalRequests: number;
  totalTokens: number;
  totalCostUsd: number;
  rateLimitRequests: AiQuotaWindow | null;
  rateLimitTokens: AiQuotaWindow | null;
  oauthSession?: AiQuotaWindow | null;
  oauthWeekly?: AiQuotaWindow | null;
  cooldownUntil: number | null;
  lastUsedAt: number | null;
  lastModel: string | null;
}

type StoredUsageMap = Record<string, StoredAccountUsage>;

export interface AccountStoreDeps {
  userDataDir: string;
  encrypt: (plain: string) => Promise<string>;
  decrypt: (encoded: string) => Promise<string>;
  now?: () => number;
  homeDir?: string;
}

function asObj(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function emptyAntigravityState(): AntigravityAccountState {
  return {
    cliInstalled: false,
    accounts: [],
    activeAccountId: null,
    selectedAccountId: null,
    currentAccount: null,
    error: null,
  };
}

function emptyUsageRecord(): StoredAccountUsage {
  return {
    events: [],
    totalRequests: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    rateLimitRequests: null,
    rateLimitTokens: null,
    oauthSession: null,
    oauthWeekly: null,
    cooldownUntil: null,
    lastUsedAt: null,
    lastModel: null,
  };
}

function localMidnightMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function writeAtomicJson(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, content, { mode: 0o600, encoding: 'utf8' });
    renameSync(tmp, targetPath);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup failure for temporary file.
    }
    throw error;
  }
}

export class AccountStore {
  private readonly userDataDir: string;
  private readonly encrypt: (plain: string) => Promise<string>;
  private readonly decrypt: (encoded: string) => Promise<string>;
  private readonly now: () => number;
  private readonly homeDir: string;
  private cachedStore: { mtimeMs: number; size: number; data: StoredAccountsFile } | null = null;
  private cachedUsage: { mtimeMs: number; size: number; data: StoredUsageMap } | null = null;

  constructor(deps: AccountStoreDeps) {
    this.userDataDir = deps.userDataDir;
    this.encrypt = deps.encrypt;
    this.decrypt = deps.decrypt;
    this.now = deps.now ?? Date.now;
    this.homeDir = deps.homeDir ?? homedir();
  }

  private accountsPath(): string {
    return join(this.userDataDir, 'ai-accounts.json');
  }

  private usagePath(): string {
    return join(this.userDataDir, 'ai-accounts-usage.json');
  }

  private legacyKeysPath(): string {
    return join(this.userDataDir, 'ai-keys.json');
  }

  private readStore(): StoredAccountsFile {
    const filePath = this.accountsPath();
    try {
      const st = statSync(filePath);
      if (
        this.cachedStore &&
        this.cachedStore.mtimeMs === st.mtimeMs &&
        this.cachedStore.size === st.size
      ) {
        return structuredClone(this.cachedStore.data);
      }
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredAccountsFile>;
      if (Array.isArray(parsed.accounts)) {
        const normalized: StoredAccountsFile = {
          version: 1,
          accounts: parsed.accounts,
          activeByProvider: parsed.activeByProvider ?? {},
          autoFailover: parsed.autoFailover ?? true,
        };
        this.cachedStore = { mtimeMs: st.mtimeMs, size: st.size, data: structuredClone(normalized) };
        return normalized;
      }
    } catch {
      this.cachedStore = null;
      // Fall through to legacy migration / empty store.
    }

    // Seamless one-time migration from legacy single-key `ai-keys.json`.
    const migrated: StoredAccountsFile = {
      version: 1,
      accounts: [],
      activeByProvider: {},
      autoFailover: true,
    };
    if (existsSync(this.legacyKeysPath())) {
      try {
        const legacy = JSON.parse(readFileSync(this.legacyKeysPath(), 'utf8')) as Partial<
          Record<AiAccountProvider, string>
        >;
        const providers: readonly AiAccountProvider[] = ['anthropic', 'gemini', 'openai'];
        for (const provider of providers) {
          const encoded = legacy[provider];
          if (typeof encoded === 'string' && encoded.length > 0) {
            const id = `acct_${provider}_default`;
            migrated.accounts.push({
              id,
              provider,
              label: 'Default',
              kind: 'api-key',
              encryptedKey: encoded,
              keyHint: 'Saved key',
              dailyTokenLimit: null,
              createdAt: this.now(),
            });
            migrated.activeByProvider[provider] = id;
          }
        }
        if (migrated.accounts.length > 0) {
          this.writeStore(migrated);
        }
      } catch {
        // Ignore corrupt legacy file.
      }
    }
    return migrated;
  }

  private writeStore(file: StoredAccountsFile): void {
    const filePath = this.accountsPath();
    writeAtomicJson(filePath, JSON.stringify(file, null, 2));
    try {
      const st = statSync(filePath);
      this.cachedStore = { mtimeMs: st.mtimeMs, size: st.size, data: structuredClone(file) };
    } catch {
      this.cachedStore = null;
    }
  }

  private readUsage(): StoredUsageMap {
    const filePath = this.usagePath();
    try {
      const st = statSync(filePath);
      if (
        this.cachedUsage &&
        this.cachedUsage.mtimeMs === st.mtimeMs &&
        this.cachedUsage.size === st.size
      ) {
        return structuredClone(this.cachedUsage.data);
      }
      const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
      const normalized = asObj(parsed) as StoredUsageMap;
      this.cachedUsage = { mtimeMs: st.mtimeMs, size: st.size, data: structuredClone(normalized) };
      return normalized;
    } catch {
      this.cachedUsage = null;
      return {};
    }
  }

  private writeUsage(usage: StoredUsageMap): void {
    const filePath = this.usagePath();
    writeAtomicJson(filePath, JSON.stringify(usage));
    try {
      const st = statSync(filePath);
      this.cachedUsage = { mtimeMs: st.mtimeMs, size: st.size, data: structuredClone(usage) };
    } catch {
      this.cachedUsage = null;
    }
  }

  private summarizeUsage(
    usageRec: StoredAccountUsage | undefined,
    dailyTokenLimit: number | null,
  ): AiAccountUsageSummary {
    const nowMs = this.now();
    const midnight = localMidnightMs(nowMs);
    const cutoff5h = nowMs - FIVE_HOURS_MS;
    const cutoff7d = nowMs - SEVEN_DAYS_MS;

    let requestsToday = 0;
    let inputTokensToday = 0;
    let outputTokensToday = 0;
    let cachedTokensToday = 0;
    let costTodayUsd = 0;
    let requests5h = 0;
    let tokens5h = 0;
    let requests7d = 0;
    let tokens7d = 0;
    let cost7dUsd = 0;

    for (const ev of usageRec?.events ?? []) {
      const tok = ev.inputTokens + ev.outputTokens;
      if (ev.at >= midnight) {
        requestsToday += 1;
        inputTokensToday += ev.inputTokens;
        outputTokensToday += ev.outputTokens;
        cachedTokensToday += ev.cachedTokens;
        costTodayUsd += ev.costUsd;
      }
      if (ev.at >= cutoff5h) {
        requests5h += 1;
        tokens5h += tok;
      }
      if (ev.at >= cutoff7d) {
        requests7d += 1;
        tokens7d += tok;
        cost7dUsd += ev.costUsd;
      }
    }

    const tokensToday = inputTokensToday + outputTokensToday;
    const dailyPercent =
      dailyTokenLimit && dailyTokenLimit > 0
        ? Math.min(100, Math.round((tokensToday / dailyTokenLimit) * 100))
        : null;

    const cooldown =
      usageRec?.cooldownUntil && usageRec.cooldownUntil > nowMs ? usageRec.cooldownUntil : null;

    // Clear stale rate-limit windows once their reset time has passed.
    const cleanWindow = (w: AiQuotaWindow | null | undefined): AiQuotaWindow | null => {
      if (!w) return null;
      if (w.resetsAt !== null && w.resetsAt <= nowMs) return null;
      return w;
    };

    return {
      requestsToday,
      inputTokensToday,
      outputTokensToday,
      cachedTokensToday,
      costTodayUsd: Math.round(costTodayUsd * 10_000) / 10_000,
      requests5h,
      tokens5h,
      requests7d,
      tokens7d,
      cost7dUsd: Math.round(cost7dUsd * 10_000) / 10_000,
      totalRequests: usageRec?.totalRequests ?? 0,
      totalTokens: usageRec?.totalTokens ?? 0,
      totalCostUsd: Math.round((usageRec?.totalCostUsd ?? 0) * 10_000) / 10_000,
      dailyTokenLimit,
      dailyPercent,
      rateLimitRequests: cleanWindow(usageRec?.rateLimitRequests),
      rateLimitTokens: cleanWindow(usageRec?.rateLimitTokens),
      oauthSession: cleanWindow(usageRec?.oauthSession),
      oauthWeekly: cleanWindow(usageRec?.oauthWeekly),
      cooldownUntil: cooldown,
      lastUsedAt: usageRec?.lastUsedAt ?? null,
      lastModel: usageRec?.lastModel ?? null,
    };
  }

  hasProviderKey(provider: AiAccountProvider): boolean {
    const store = this.readStore();
    return store.accounts.some((a) => a.provider === provider && a.kind === 'api-key' && Boolean(a.encryptedKey));
  }

  getSnapshot(extras?: {
    antigravity?: AntigravityAccountState;
    activeLogin?: CliLoginSessionState | null;
  }): AiAccountsSnapshot {
    const store = this.readStore();
    const usageMap = this.readUsage();
    const nowMs = this.now();
    const accounts: AiAccountSummary[] = store.accounts.map((a) => {
      const active = store.activeByProvider[a.provider] === a.id;
      const usage = this.summarizeUsage(usageMap[a.id], a.dailyTokenLimit ?? null);
      let email: string | null = null;
      let planLabel: string | null = a.cachedPlanLabel ?? null;
      let signedIn = a.kind === 'api-key' && Boolean(a.encryptedKey);
      if (a.kind === 'cli-profile' && a.cliConfigDir) {
        const identity = readCliProfileIdentity(a.provider, a.cliConfigDir);
        email = identity.email;
        planLabel = identity.planLabel ?? a.cachedPlanLabel ?? null;
        signedIn = identity.signedIn || Boolean(a.cachedSignedIn);
      }
      let status: AiAccountStatus =
        a.kind === 'cli-profile' ? (signedIn ? 'ready' : 'needs-login') : 'ready';
      if (usage.cooldownUntil !== null && usage.cooldownUntil > nowMs) {
        status = 'rate-limited';
      } else if (a.lastError && /401|403|rejected|invalid|unauthorized/i.test(a.lastError)) {
        status = 'invalid';
      }
      return {
        id: a.id,
        provider: a.provider,
        label: a.label,
        kind: a.kind,
        keyHint: a.keyHint ?? null,
        cliConfigDir: a.cliConfigDir ?? null,
        email,
        planLabel,
        signedIn,
        active,
        status,
        lastError: a.lastError ?? null,
        lastCheckedAt: a.lastCheckedAt ?? null,
        modelCount: a.modelCount ?? null,
        usage,
        createdAt: a.createdAt,
      };
    });

    const antigravity = extras?.antigravity ?? emptyAntigravityState();
    const systemCli = detectSystemCliLogins(this.homeDir);

    return {
      accounts,
      activeByProvider: { ...store.activeByProvider },
      autoFailover: store.autoFailover,
      systemCliLogins: {
        ...systemCli,
        antigravity: antigravity.currentAccount?.email ?? null,
      },
      antigravity,
      activeLogin: extras?.activeLogin ?? null,
    };
  }

  /** Backward-compatible single-key setter (updates active API-key account or clears all for provider). */
  async setLegacyKey(provider: AiAccountProvider, key: string | null): Promise<void> {
    const store = this.readStore();
    if (key === null) {
      const activeId = store.activeByProvider[provider];
      const target =
        store.accounts.find((a) => a.id === activeId && a.kind === 'api-key') ??
        store.accounts.find((a) => a.provider === provider && a.kind === 'api-key');
      if (target) {
        this.removeAccount(target.id);
      }
      return;
    }
    const activeId = store.activeByProvider[provider];
    const existing = store.accounts.find((a) => a.id === activeId && a.kind === 'api-key');
    await this.saveAccount({
      ...(existing ? { id: existing.id } : {}),
      provider,
      label: existing?.label ?? 'Default',
      kind: 'api-key',
      apiKey: key,
      setActive: true,
    });
  }

  async saveAccount(input: AiAccountInput): Promise<AiAccountsSnapshot> {
    const store = this.readStore();
    const cleanLabel = input.label.trim().slice(0, 64) || 'Account';
    const kind: AiAccountKind = input.kind ?? 'api-key';
    const existingIdx = input.id ? store.accounts.findIndex((a) => a.id === input.id) : -1;
    const existing = existingIdx >= 0 ? store.accounts[existingIdx] : undefined;

    let encryptedKey = existing?.encryptedKey;
    let keyHint = existing?.keyHint;
    if (kind === 'api-key') {
      const trimmedKey = input.apiKey?.trim();
      if (trimmedKey) {
        encryptedKey = await this.encrypt(trimmedKey);
        keyHint = maskApiKey(trimmedKey);
      } else if (!encryptedKey) {
        throw new Error('API key is required for an API-key account.');
      }
    }

    const id = existing?.id ?? `acct_${input.provider}_${randomUUID().slice(0, 8)}`;
    let cliConfigDir = existing?.cliConfigDir;
    if (kind === 'cli-profile') {
      cliConfigDir =
        cliConfigDir ?? join(this.userDataDir, 'cli-accounts', input.provider, id);
      prepareCliProfileDir(input.provider, cliConfigDir);
    }

    const nextRecord: StoredAccount = {
      id,
      provider: input.provider,
      label: cleanLabel,
      kind,
      ...(encryptedKey !== undefined ? { encryptedKey } : {}),
      ...(keyHint !== undefined ? { keyHint } : {}),
      ...(cliConfigDir !== undefined ? { cliConfigDir } : {}),
      dailyTokenLimit:
        input.dailyTokenLimit !== undefined
          ? input.dailyTokenLimit
          : (existing?.dailyTokenLimit ?? null),
      lastError: input.apiKey?.trim() ? null : (existing?.lastError ?? null),
      lastCheckedAt: existing?.lastCheckedAt ?? null,
      modelCount: existing?.modelCount ?? null,
      createdAt: existing?.createdAt ?? this.now(),
    };

    if (existingIdx >= 0) {
      store.accounts[existingIdx] = nextRecord;
    } else {
      store.accounts.push(nextRecord);
    }

    if (input.setActive !== false && (input.setActive === true || !store.activeByProvider[input.provider])) {
      store.activeByProvider[input.provider] = id;
    }

    this.writeStore(store);
    return this.getSnapshot();
  }

  removeAccount(accountId: string): AiAccountsSnapshot {
    const store = this.readStore();
    const target = store.accounts.find((a) => a.id === accountId);
    if (!target) return this.getSnapshot();
    store.accounts = store.accounts.filter((a) => a.id !== accountId);
    if (store.activeByProvider[target.provider] === accountId) {
      const replacement = store.accounts.find((a) => a.provider === target.provider);
      if (replacement) store.activeByProvider[target.provider] = replacement.id;
      else {
        const nextActive = Object.fromEntries(
          Object.entries(store.activeByProvider).filter(([k]) => k !== target.provider),
        ) as Partial<Record<AiAccountProvider, string>>;
        store.activeByProvider = nextActive;
      }
    }
    this.writeStore(store);
    const usage = this.readUsage();
    if (accountId in usage) {
      const pruned: StoredUsageMap = Object.fromEntries(
        Object.entries(usage).filter(([k]) => k !== accountId),
      );
      this.writeUsage(pruned);
    }
    if (target.kind === 'cli-profile' && target.cliConfigDir) {
      try {
        rmSync(target.cliConfigDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure for deleted profile directory.
      }
    }
    return this.getSnapshot();
  }

  selectAccount(provider: AiAccountProvider, accountId: string): AiAccountsSnapshot {
    const store = this.readStore();
    const match = store.accounts.find((a) => a.id === accountId && a.provider === provider);
    if (!match) throw new Error('Account not found for this provider.');
    store.activeByProvider[provider] = accountId;
    this.writeStore(store);
    return this.getSnapshot();
  }

  setAutoFailover(enabled: boolean): AiAccountsSnapshot {
    const store = this.readStore();
    store.autoFailover = enabled;
    this.writeStore(store);
    return this.getSnapshot();
  }

  isAutoFailoverEnabled(): boolean {
    return this.readStore().autoFailover;
  }

  /** Resolves the best active API key for a provider, optionally skipping rate-limited accounts. */
  async resolveApiKey(
    provider: AiAccountProvider,
    excludeAccountIds?: ReadonlySet<string>,
  ): Promise<{ accountId: string; label: string; apiKey: string; failedOverFrom?: string }> {
    const store = this.readStore();
    const usageMap = this.readUsage();
    const nowMs = this.now();
    const candidates = store.accounts.filter(
      (a) => a.provider === provider && a.kind === 'api-key' && Boolean(a.encryptedKey),
    );
    if (candidates.length === 0) {
      throw new Error('No key saved for this provider.');
    }

    const activeId = store.activeByProvider[provider];
    const active = candidates.find((a) => a.id === activeId) ?? candidates[0];
    if (!active) throw new Error('No key saved for this provider.');

    const isCoolingDown = (id: string): boolean => {
      const until = usageMap[id]?.cooldownUntil;
      return typeof until === 'number' && until > nowMs;
    };

    const isExcluded = (id: string): boolean => Boolean(excludeAccountIds?.has(id));

    let chosen = active;
    let failedOverFrom: string | undefined;

    if (isExcluded(active.id) || (store.autoFailover && isCoolingDown(active.id))) {
      const healthy = candidates.find((a) => !isExcluded(a.id) && !isCoolingDown(a.id));
      if (healthy) {
        chosen = healthy;
        if (healthy.id !== active.id) failedOverFrom = active.label;
      } else if (isExcluded(active.id)) {
        const fallback = candidates.find((a) => !isExcluded(a.id));
        if (!fallback) throw new Error('All accounts for this provider are rate-limited.');
        chosen = fallback;
        failedOverFrom = active.label;
      }
    }

    if (!chosen.encryptedKey) throw new Error('No key saved for this provider.');
    const apiKey = await this.decrypt(chosen.encryptedKey);
    return {
      accountId: chosen.id,
      label: chosen.label,
      apiKey,
      ...(failedOverFrom !== undefined ? { failedOverFrom } : {}),
    };
  }

  async decryptAccountKey(accountId: string): Promise<{ provider: AiAccountProvider; label: string; apiKey: string }> {
    const store = this.readStore();
    const account = store.accounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Account not found.');
    if (account.kind !== 'api-key' || !account.encryptedKey) {
      throw new Error('CLI profile accounts authenticate directly through the terminal CLI.');
    }
    return {
      provider: account.provider,
      label: account.label,
      apiKey: await this.decrypt(account.encryptedKey),
    };
  }

  getAccountRecord(accountId: string): {
    id: string;
    provider: AiAccountProvider;
    label: string;
    kind: AiAccountKind;
    cliConfigDir: string | null;
  } | null {
    const account = this.readStore().accounts.find((a) => a.id === accountId);
    if (!account) return null;
    return {
      id: account.id,
      provider: account.provider,
      label: account.label,
      kind: account.kind,
      cliConfigDir: account.cliConfigDir ?? null,
    };
  }

  /** Builds CLI environment overrides & API-key unset lists for Claude / Gemini / Codex workers. */
  async resolveCliAccountEnv(
    agentId: 'claude' | 'gemini' | 'codex',
  ): Promise<{ accountId: string | null; env: Record<string, string>; unsetEnv: string[] }> {
    const provider: AiAccountProvider =
      agentId === 'claude' ? 'anthropic' : agentId === 'gemini' ? 'gemini' : 'openai';
    const store = this.readStore();
    const activeId = store.activeByProvider[provider];
    const active =
      store.accounts.find((a) => a.id === activeId) ??
      store.accounts.find((a) => a.provider === provider);
    if (!active) return { accountId: null, env: {}, unsetEnv: [] };

    if (active.kind === 'cli-profile' && active.cliConfigDir) {
      prepareCliProfileDir(provider, active.cliConfigDir);
      if (agentId === 'claude') {
        return {
          accountId: active.id,
          env: { CLAUDE_CONFIG_DIR: active.cliConfigDir },
          unsetEnv: [...CLAUDE_CONFLICTING_AUTH_ENV_VARS],
        };
      }
      if (agentId === 'gemini') {
        return {
          accountId: active.id,
          env: { GEMINI_CLI_HOME: active.cliConfigDir },
          unsetEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
        };
      }
      return {
        accountId: active.id,
        env: { CODEX_HOME: active.cliConfigDir },
        unsetEnv: ['OPENAI_API_KEY'],
      };
    }

    if (active.kind === 'api-key' && active.encryptedKey) {
      try {
        const apiKey = await this.decrypt(active.encryptedKey);
        if (agentId === 'claude') {
          return { accountId: active.id, env: { ANTHROPIC_API_KEY: apiKey }, unsetEnv: [] };
        }
        if (agentId === 'gemini') {
          return {
            accountId: active.id,
            env: { GEMINI_API_KEY: apiKey, GOOGLE_API_KEY: apiKey },
            unsetEnv: [],
          };
        }
        return { accountId: active.id, env: { OPENAI_API_KEY: apiKey }, unsetEnv: [] };
      } catch {
        return { accountId: active.id, env: {}, unsetEnv: [] };
      }
    }
    return { accountId: null, env: {}, unsetEnv: [] };
  }

  recordUsage(params: {
    accountId: string;
    provider: AiAccountProvider;
    model: string;
    usage?: TokenUsageReading | null;
    rateLimits?: RateLimitReading | null;
  }): void {
    const usageMap = this.readUsage();
    const rec = usageMap[params.accountId] ?? emptyUsageRecord();
    const nowMs = this.now();
    const inputTokens = params.usage?.inputTokens ?? 0;
    const outputTokens = params.usage?.outputTokens ?? 0;
    const cachedTokens = params.usage?.cachedTokens ?? 0;
    const costUsd = estimateTokenCostUsd(
      params.provider,
      params.model,
      inputTokens,
      outputTokens,
      cachedTokens,
    );

    const cutoff7d = nowMs - SEVEN_DAYS_MS;
    rec.events = [
      ...rec.events.filter((e) => e.at >= cutoff7d).slice(-(MAX_USAGE_EVENTS - 1)),
      { at: nowMs, model: params.model, inputTokens, outputTokens, cachedTokens, costUsd },
    ];
    rec.totalRequests += 1;
    rec.totalTokens += inputTokens + outputTokens;
    rec.totalCostUsd += costUsd;
    rec.lastUsedAt = nowMs;
    rec.lastModel = params.model;
    if (params.rateLimits?.requests) rec.rateLimitRequests = params.rateLimits.requests;
    if (params.rateLimits?.tokens) rec.rateLimitTokens = params.rateLimits.tokens;
    // Successful response clears prior error/cooldown.
    rec.cooldownUntil = null;
    usageMap[params.accountId] = rec;
    this.writeUsage(usageMap);

    const store = this.readStore();
    const acct = store.accounts.find((a) => a.id === params.accountId);
    if (acct && acct.lastError) {
      acct.lastError = null;
      this.writeStore(store);
    }
  }

  recordRateLimit(
    accountId: string,
    cooldownMs: number,
    message: string,
    rateLimits?: RateLimitReading | null,
  ): void {
    const usageMap = this.readUsage();
    const rec = usageMap[accountId] ?? emptyUsageRecord();
    const nowMs = this.now();
    rec.cooldownUntil = nowMs + Math.max(5_000, cooldownMs);
    if (rateLimits?.requests) rec.rateLimitRequests = rateLimits.requests;
    if (rateLimits?.tokens) rec.rateLimitTokens = rateLimits.tokens;
    usageMap[accountId] = rec;
    this.writeUsage(usageMap);

    const store = this.readStore();
    const acct = store.accounts.find((a) => a.id === accountId);
    if (acct) {
      acct.lastError = message.slice(0, 240);
      this.writeStore(store);
    }
  }

  recordProbeResult(
    accountId: string,
    result: {
      ok: boolean;
      modelCount?: number;
      error?: string | null;
      rateLimits?: RateLimitReading | null;
      oauthSession?: AiQuotaWindow | null;
      oauthWeekly?: AiQuotaWindow | null;
      planLabel?: string | null;
      signedIn?: boolean;
    },
  ): AiAccountsSnapshot {
    const store = this.readStore();
    const acct = store.accounts.find((a) => a.id === accountId);
    if (acct) {
      acct.lastCheckedAt = this.now();
      acct.lastError = result.ok ? null : (result.error?.slice(0, 240) ?? 'Check failed');
      if (result.modelCount !== undefined) acct.modelCount = result.modelCount;
      if (result.planLabel !== undefined) acct.cachedPlanLabel = result.planLabel;
      if (result.signedIn !== undefined) acct.cachedSignedIn = result.signedIn;
      this.writeStore(store);
    }
    if (
      result.rateLimits ||
      result.oauthSession !== undefined ||
      result.oauthWeekly !== undefined
    ) {
      const usageMap = this.readUsage();
      const rec = usageMap[accountId] ?? emptyUsageRecord();
      if (result.rateLimits?.requests) rec.rateLimitRequests = result.rateLimits.requests;
      if (result.rateLimits?.tokens) rec.rateLimitTokens = result.rateLimits.tokens;
      if (result.oauthSession !== undefined) rec.oauthSession = result.oauthSession;
      if (result.oauthWeekly !== undefined) rec.oauthWeekly = result.oauthWeekly;
      if (result.ok) rec.cooldownUntil = null;
      usageMap[accountId] = rec;
      this.writeUsage(usageMap);
    }
    return this.getSnapshot();
  }
}
