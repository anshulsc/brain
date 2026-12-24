import { ADAPTERS } from '../providers/providers.js';
import { KIMI_MODEL, kimiExecutable } from '../providers/kimi.js';
import { getCliAdapter, listCliAgents } from '../cli/registry.js';
import { buildCliSignInScript, readCliProfileIdentity } from '../accounts/accounts.js';
import { deleteClaudeKeychainCredentials } from '../accounts/cliLogin.js';
import {
  AI_CHANNELS,
  AI_PROVIDERS,
  isAiProvider,
  rankModels,
  type AiAccountInput,
  type AiAccountProvider,
  type AiAntigravityAction,
} from '../../../../shared/ipc/ai.js';
import {
  accountStore,
  antigravityManager,
  cliLoginManager,
  fullAccountsSnapshot,
  handle,
  hasKeyFor,
  setKey,
  verifyCliProfileAccount,
} from './context.js';
import { RateLimited, sendWithMeta } from './http.js';

function isAccountProvider(value: unknown): value is AiAccountProvider {
  return value === 'anthropic' || value === 'gemini' || value === 'openai';
}

function parseAccountInput(raw: unknown): AiAccountInput {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Bad account payload.');
  }
  const obj = raw as Record<string, unknown>;
  if (!isAccountProvider(obj.provider)) throw new Error('Unsupported account provider.');
  const label = typeof obj.label === 'string' ? obj.label.trim() : '';
  if (!label || label.length > 64) throw new Error('Account label must be 1–64 characters.');
  const kind = obj.kind === 'cli-profile' ? 'cli-profile' : 'api-key';
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0 && obj.id.length <= 80
      ? obj.id.trim()
      : undefined;
  const apiKey =
    typeof obj.apiKey === 'string' && obj.apiKey.trim().length > 0 && obj.apiKey.length < 512
      ? obj.apiKey.trim()
      : undefined;
  const dailyTokenLimit =
    obj.dailyTokenLimit === null
      ? null
      : typeof obj.dailyTokenLimit === 'number' &&
          Number.isFinite(obj.dailyTokenLimit) &&
          obj.dailyTokenLimit > 0
        ? Math.round(obj.dailyTokenLimit)
        : undefined;
  const setActive = typeof obj.setActive === 'boolean' ? obj.setActive : undefined;
  return {
    provider: obj.provider,
    label,
    kind,
    ...(id !== undefined ? { id } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(dailyTokenLimit !== undefined ? { dailyTokenLimit } : {}),
    ...(setActive !== undefined ? { setActive } : {}),
  };
}

let cliLoginManagerTouched = false;

function activeCliLoginManager(): ReturnType<typeof cliLoginManager> {
  cliLoginManagerTouched = true;
  return cliLoginManager();
}

export function cancelActiveCliLogin(): void {
  if (!cliLoginManagerTouched) return;
  cliLoginManager().cancel();
}

export function registerAccountsIpc(): void {
  handle(AI_CHANNELS.status, () =>
    Object.fromEntries(
      AI_PROVIDERS.map((provider) => [
        provider,
        provider === 'kimi' ? kimiExecutable() !== null : hasKeyFor(provider),
      ]),
    ),
  );
  handle(AI_CHANNELS.listCliAgents, () => listCliAgents(false));
  handle(AI_CHANNELS.setKey, (provider, key) => {
    if (
      !isAccountProvider(provider) ||
      !(key === null || (typeof key === 'string' && key.trim().length > 0 && key.length < 512))
    ) {
      throw new Error('Bad key.');
    }
    return setKey(provider, key);
  });
  handle(AI_CHANNELS.accounts, () => fullAccountsSnapshot());
  handle(AI_CHANNELS.saveAccount, async (input) => {
    await accountStore().saveAccount(parseAccountInput(input));
    return fullAccountsSnapshot();
  });
  handle(AI_CHANNELS.removeAccount, async (accountId) => {
    if (typeof accountId !== 'string' || !accountId.trim()) throw new Error('Bad account id.');
    const id = accountId.trim();
    const record = accountStore().getAccountRecord(id);
    if (record?.kind === 'cli-profile' && record.provider === 'anthropic' && record.cliConfigDir) {
      await deleteClaudeKeychainCredentials(record.cliConfigDir);
    }
    accountStore().removeAccount(id);
    return fullAccountsSnapshot();
  });
  handle(AI_CHANNELS.selectAccount, async (provider, accountId) => {
    if (!isAccountProvider(provider) || typeof accountId !== 'string' || !accountId.trim()) {
      throw new Error('Bad account selection.');
    }
    accountStore().selectAccount(provider, accountId.trim());
    return fullAccountsSnapshot();
  });
  handle(AI_CHANNELS.checkAccount, async (accountId) => {
    if (typeof accountId !== 'string' || !accountId.trim()) throw new Error('Bad account id.');
    const id = accountId.trim();
    const record = accountStore().getAccountRecord(id);
    if (!record) throw new Error('Account not found.');
    if (record.kind === 'cli-profile') return verifyCliProfileAccount(id);

    const { provider, apiKey } = await accountStore().decryptAccountKey(id);
    const adapter = ADAPTERS[provider];
    try {
      const { json, rateLimits } = await sendWithMeta(
        adapter.models(apiKey),
        15_000,
        undefined,
        provider,
      );
      const ids = rankModels(provider, adapter.readModels(json));
      accountStore().recordProbeResult(id, { ok: true, modelCount: ids.length, rateLimits });
    } catch (error) {
      if (error instanceof RateLimited) {
        accountStore().recordRateLimit(id, error.cooldownMs, error.message, error.rateLimits);
      }
      accountStore().recordProbeResult(id, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return fullAccountsSnapshot();
  });
  handle(AI_CHANNELS.signInAccount, async (accountId, rawOptions) => {
    if (typeof accountId !== 'string' || !accountId.trim()) throw new Error('Bad account id.');
    const id = accountId.trim();
    const copyLink =
      typeof rawOptions === 'object' &&
      rawOptions !== null &&
      (rawOptions as { copyLink?: unknown }).copyLink === true;
    const record = accountStore().getAccountRecord(id);
    if (!record || record.kind !== 'cli-profile' || !record.cliConfigDir) {
      throw new Error('Browser OAuth sign-in is for CLI OAuth / Google Auth accounts.');
    }
    const cliId =
      record.provider === 'anthropic' ? 'claude' : record.provider === 'gemini' ? 'gemini' : 'codex';
    const adapter = getCliAdapter(cliId);
    const executable = adapter.findExecutable();
    if (!executable) {
      throw new Error(`${adapter.label} CLI (\`${adapter.binary}\`) is not installed. ${adapter.authHint}`);
    }
    const mgr = activeCliLoginManager();
    let loginState;
    if (record.provider === 'anthropic') {
      loginState = mgr.startClaudeLogin({
        accountId: id,
        configDir: record.cliConfigDir,
        executable,
        copyLink,
        onSuccess: async () => {
          await verifyCliProfileAccount(id);
        },
      });
    } else if (record.provider === 'openai') {
      loginState = mgr.startCodexLogin({
        accountId: id,
        configDir: record.cliConfigDir,
        executable,
        copyLink,
        onSuccess: async () => {
          await verifyCliProfileAccount(id);
        },
      });
    } else {
      const { command, scriptPath } = buildCliSignInScript({
        provider: 'gemini',
        label: record.label,
        configDir: record.cliConfigDir,
        executable,
      });
      const cfgDir = record.cliConfigDir;
      loginState = await mgr.startGeminiCliLogin({
        accountId: id,
        configDir: cfgDir,
        scriptPath,
        command,
        isSignedIn: () => readCliProfileIdentity('gemini', cfgDir).signedIn,
      });
    }
    return {
      launched: true,
      command: loginState.command ?? '',
      login: loginState,
      snapshot: await fullAccountsSnapshot(),
    };
  });
  handle(AI_CHANNELS.loginState, async () => ({
    login: activeCliLoginManager().getState(),
    snapshot: await fullAccountsSnapshot(),
  }));
  handle(AI_CHANNELS.submitLoginCode, async (flowId, code) => {
    if (typeof flowId !== 'string' || !flowId.trim() || typeof code !== 'string' || !code.trim()) {
      throw new Error('Paste the auth code or callback URL first.');
    }
    const login = activeCliLoginManager().submitCode(flowId.trim(), code);
    return { login, snapshot: await fullAccountsSnapshot() };
  });
  handle(AI_CHANNELS.cancelLogin, async (flowId) => {
    const id = typeof flowId === 'string' && flowId.trim() ? flowId.trim() : undefined;
    const login = activeCliLoginManager().cancel(id);
    return { login, snapshot: await fullAccountsSnapshot() };
  });
  handle(AI_CHANNELS.antigravityAction, async (rawAction, arg, rawOptions) => {
    const validActions: readonly AiAntigravityAction[] = [
      'signIn',
      'addAccount',
      'saveCurrent',
      'select',
      'remove',
      'usage',
    ];
    const action = validActions.find((a) => a === rawAction);
    if (!action) throw new Error('Unsupported Antigravity action.');
    const copyLink =
      typeof rawOptions === 'object' &&
      rawOptions !== null &&
      (rawOptions as { copyLink?: unknown }).copyLink === true;
    const agyMgr = antigravityManager();

    if (action === 'saveCurrent') {
      await agyMgr.saveCurrentAccount();
    } else if (action === 'select') {
      if (typeof arg !== 'string' || !arg.trim()) throw new Error('Account id required.');
      await agyMgr.selectAccount(arg.trim());
    } else if (action === 'remove') {
      if (typeof arg !== 'string' || !arg.trim()) throw new Error('Account id required.');
      await agyMgr.removeAccount(arg.trim());
    } else if (action === 'usage') {
      await agyMgr.refreshUsage();
    } else {
      const executable = getCliAdapter('antigravity').findExecutable();
      if (!executable) {
        throw new Error('Antigravity CLI (`agy`) is not installed on PATH.');
      }
      await agyMgr.saveCurrentAccount().catch(() => undefined);
      activeCliLoginManager().startAntigravityLogin({
        executable,
        copyLink,
        onSuccess: async () => {
          await agyMgr.saveCurrentAccount();
        },
      });
    }
    return {
      login: activeCliLoginManager().getState(),
      snapshot: await fullAccountsSnapshot(),
    };
  });
  handle(AI_CHANNELS.setAutoFailover, async (enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Bad auto-failover setting.');
    accountStore().setAutoFailover(enabled);
    return fullAccountsSnapshot();
  });
  handle(AI_CHANNELS.models, async (provider) => {
    if (!isAiProvider(provider)) throw new Error('Unknown provider.');
    if (provider === 'kimi') return [KIMI_MODEL, 'kimi-k2.5', 'kimi-k2-thinking'];
    const adapter = ADAPTERS[provider];
    const resolved = await accountStore().resolveApiKey(provider);
    const { json, rateLimits } = await sendWithMeta(
      adapter.models(resolved.apiKey),
      20_000,
      undefined,
      provider,
    );
    const ids = rankModels(provider, adapter.readModels(json));
    accountStore().recordProbeResult(resolved.accountId, {
      ok: true,
      modelCount: ids.length,
      rateLimits,
    });
    return ids;
  });
}
