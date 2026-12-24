import {
  app,
  ipcMain,
  net,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import { RENDERER_ORIGIN } from '../../../main/security.js';
import { decryptKeychainSecret } from '../../security/keychain.js';
import { getCliAdapter } from '../cli/registry.js';
import {
  AccountStore,
  parseQuotaCooldownMs,
  readCliProfileIdentity,
  type TokenUsageReading,
} from '../accounts/accounts.js';
import {
  AntigravityAccountManager,
  defaultAntigravityVaultPath,
  fetchGoogleUserInfoIdentity,
} from '../accounts/antigravityAccounts.js';
import {
  CliLoginManager,
  fetchClaudeOAuthUsage,
  readClaudeOAuthCredentials,
} from '../accounts/cliLogin.js';
import type { AiAccountProvider, AiAccountsSnapshot } from '../../../../shared/ipc/ai.js';

let cachedAccountStore: AccountStore | null = null;
let cachedAntigravityManager: AntigravityAccountManager | null = null;
let cachedCliLoginManager: CliLoginManager | null = null;

async function encryptSecret(plain: string): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('The macOS Keychain is unavailable.');
  }
  return (await safeStorage.encryptStringAsync(plain)).toString('base64');
}

async function decryptSecret(encoded: string): Promise<string> {
  return decryptKeychainSecret(encoded);
}

export function accountStore(): AccountStore {
  if (cachedAccountStore) return cachedAccountStore;
  cachedAccountStore = new AccountStore({
    userDataDir: app.getPath('userData'),
    encrypt: encryptSecret,
    decrypt: decryptSecret,
  });
  return cachedAccountStore;
}

export function antigravityManager(): AntigravityAccountManager {
  if (cachedAntigravityManager) return cachedAntigravityManager;
  cachedAntigravityManager = new AntigravityAccountManager({
    vaultPath: defaultAntigravityVaultPath(app.getPath('userData')),
    encrypt: encryptSecret,
    decrypt: decryptSecret,
    lookupIdentity: (token) =>
      fetchGoogleUserInfoIdentity(token, (url, init) => net.fetch(url, init)),
    findAgyExecutable: () => getCliAdapter('antigravity').findExecutable(),
  });
  return cachedAntigravityManager;
}

export function cliLoginManager(): CliLoginManager {
  if (cachedCliLoginManager) return cachedCliLoginManager;
  cachedCliLoginManager = new CliLoginManager({
    openExternalUrl: (url) => shell.openExternal(url),
    openPath: (filePath) => shell.openPath(filePath),
  });
  return cachedCliLoginManager;
}

export async function fullAccountsSnapshot(): Promise<AiAccountsSnapshot> {
  const antigravity = await antigravityManager().listAccounts();
  return accountStore().getSnapshot({
    antigravity,
    activeLogin: cliLoginManager().getState(),
  });
}

export async function verifyCliProfileAccount(accountId: string): Promise<AiAccountsSnapshot> {
  const record = accountStore().getAccountRecord(accountId);
  if (!record || record.kind !== 'cli-profile') return fullAccountsSnapshot();
  const cliId =
    record.provider === 'anthropic' ? 'claude' : record.provider === 'gemini' ? 'gemini' : 'codex';
  const adapter = getCliAdapter(cliId);
  if (adapter.findExecutable() === null) {
    accountStore().recordProbeResult(accountId, {
      ok: false,
      error: `${adapter.label} CLI (\`${adapter.binary}\`) not found on PATH.`,
    });
    return fullAccountsSnapshot();
  }
  const identity = record.cliConfigDir
    ? readCliProfileIdentity(record.provider, record.cliConfigDir)
    : { email: null, planLabel: null, signedIn: false };

  if (record.provider === 'anthropic' && record.cliConfigDir) {
    const creds = await readClaudeOAuthCredentials(record.cliConfigDir, {
      unsuffixedFallback: false,
    });
    const signedIn = identity.signedIn || Boolean(creds.accessToken || creds.hasRefreshToken);
    if (!signedIn) {
      accountStore().recordProbeResult(accountId, {
        ok: false,
        signedIn: false,
        error: 'Not signed in yet — click Sign in to complete Claude OAuth login.',
      });
      return fullAccountsSnapshot();
    }
    let oauthSession = null;
    let oauthWeekly = null;
    if (creds.accessToken) {
      try {
        const usage = await fetchClaudeOAuthUsage(creds.accessToken, (url, init) =>
          net.fetch(url, init),
        );
        oauthSession = usage.session;
        oauthWeekly = usage.weekly;
      } catch {
        // Usage endpoint may rate-limit or be offline; keep signed-in status verified.
      }
    }
    accountStore().recordProbeResult(accountId, {
      ok: true,
      signedIn: true,
      planLabel: creds.planLabel ?? identity.planLabel ?? 'Claude OAuth',
      modelCount: adapter.models.filter((m) => m.id !== '').length,
      ...(oauthSession !== null ? { oauthSession } : {}),
      ...(oauthWeekly !== null ? { oauthWeekly } : {}),
    });
    return fullAccountsSnapshot();
  }

  if (!identity.signedIn) {
    accountStore().recordProbeResult(accountId, {
      ok: false,
      signedIn: false,
      error: 'Not signed in yet — click Sign in to complete OAuth login.',
    });
    return fullAccountsSnapshot();
  }
  accountStore().recordProbeResult(accountId, {
    ok: true,
    signedIn: true,
    modelCount: adapter.models.filter((m) => m.id !== '').length,
  });
  return fullAccountsSnapshot();
}

export function hasKeyFor(provider: AiAccountProvider): boolean {
  return accountStore().hasProviderKey(provider);
}

export async function keyFor(provider: AiAccountProvider): Promise<string> {
  return (await accountStore().resolveApiKey(provider)).apiKey;
}

export async function setKey(provider: AiAccountProvider, key: string | null): Promise<void> {
  await accountStore().setLegacyKey(provider, key);
}

/** Exposes active Claude/Gemini/Codex/Antigravity account env vars & unset keys to Agent Studio CLI workers. */
export async function getActiveCliAccountEnv(
  agentId: 'claude' | 'gemini' | 'codex' | 'antigravity',
): Promise<{ accountId: string | null; env: Record<string, string>; unsetEnv: string[] }> {
  if (agentId === 'antigravity') {
    const state = await antigravityManager().listAccounts();
    if (state.currentAccount) {
      return {
        accountId: state.activeAccountId,
        env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        unsetEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
      };
    }
    return { accountId: null, env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, unsetEnv: [] };
  }
  return accountStore().resolveCliAccountEnv(agentId);
}

export function recordCliAccountTurn(params: {
  accountId: string;
  agentId: 'claude' | 'gemini' | 'codex';
  model: string;
  usage?: TokenUsageReading;
  rateLimitedMessage?: string;
}): void {
  const provider: AiAccountProvider =
    params.agentId === 'claude' ? 'anthropic' : params.agentId === 'gemini' ? 'gemini' : 'openai';
  if (params.rateLimitedMessage) {
    const cooldownMs = parseQuotaCooldownMs(params.rateLimitedMessage);
    accountStore().recordRateLimit(params.accountId, cooldownMs, params.rateLimitedMessage);
  } else {
    accountStore().recordUsage({
      accountId: params.accountId,
      provider,
      model: params.model || `${params.agentId}-cli`,
      ...(params.usage !== undefined ? { usage: params.usage } : {}),
    });
  }
}

/** Only Brain's own page may use the bridge: not a frame, not a page it navigated to. */
export function fromApp(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  const development = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  return (
    url.startsWith(`${RENDERER_ORIGIN}/`) ||
    (development !== undefined && url.startsWith(new URL(development).origin))
  );
}

export function handle<T>(channel: string, run: (...args: unknown[]) => T | Promise<T>): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return run(...args);
  });
}
