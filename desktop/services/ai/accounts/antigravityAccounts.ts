import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildCliRuntimePath, killProcessTree } from '../cli/process.js';
import type {
  AiQuotaWindow,
  AntigravityAccountState,
  AntigravityAccountUsage,
  AntigravityQuotaBucket,
} from '../../../../shared/ipc/ai.js';

const MAX_CREDENTIAL_BYTES = 64 * 1024;
const MAX_URL_CHARS = 16_384;
const AGY_LOGIN_REDIRECT = 'https://antigravity.google/oauth-callback';
const GOOGLE_AUTH_PATHS = new Set(['/o/oauth2/auth', '/o/oauth2/v2/auth']);
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const KEYCHAIN_TIMEOUT_MS = 4_000;
const USAGE_TIMEOUT_MS = 25_000;

export const ANTIGRAVITY_KEYCHAIN_TARGET = {
  service: 'gemini',
  account: 'antigravity',
} as const;

export interface AntigravityCredentialIdentity {
  issuer: 'https://accounts.google.com';
  subject: string;
  email: string | null;
}

export interface AntigravityNativeCredential {
  contents: string;
  authMethod: string;
  identity: AntigravityCredentialIdentity | null;
  accessToken: string;
  refreshToken: string | null;
}

export interface StoredAntigravityAccount {
  id: string;
  email: string | null;
  subject: string | null;
  authMethod: string;
  credentials: string;
  usage: AntigravityAccountUsage | null;
  createdAt: number;
  updatedAt: number;
}

interface StoredAntigravityVault {
  version: 1;
  accounts: StoredAntigravityAccount[];
  selectedAccountId: string | null;
}

export interface AntigravityCredentialBackend {
  read: () => Promise<AntigravityNativeCredential | null>;
  write: (contents: string) => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function decodeUtf8Strict(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) {
    throw new Error('Antigravity credentials could not be decoded.');
  }
  return text;
}

/** Decodes `go-keyring-base64:` / `go-keyring-encoded:` / raw JSON values written by `agy`. */
export function decodeAntigravityKeychainValue(value: string): string {
  if (Buffer.byteLength(value) > MAX_CREDENTIAL_BYTES) {
    throw new Error('Antigravity credentials exceed safe size limit.');
  }
  const trimmed = value.trim();
  if (trimmed.startsWith('go-keyring-base64:')) {
    const encoded = trimmed.slice('go-keyring-base64:'.length);
    const bytes = Buffer.from(encoded, 'base64');
    if (!encoded || bytes.toString('base64') !== encoded) {
      throw new Error('Antigravity credentials could not be decoded.');
    }
    return decodeUtf8Strict(bytes);
  }
  if (trimmed.startsWith('go-keyring-encoded:')) {
    const encoded = trimmed.slice('go-keyring-encoded:'.length);
    if (!/^(?:[\da-f]{2})+$/i.test(encoded)) {
      throw new Error('Antigravity credentials could not be decoded.');
    }
    return decodeUtf8Strict(Buffer.from(encoded, 'hex'));
  }
  return trimmed;
}

export function encodeAntigravityKeychainValue(contents: string): string {
  if (Buffer.byteLength(contents) > MAX_CREDENTIAL_BYTES) {
    throw new Error('Antigravity credentials exceed safe size limit.');
  }
  return `go-keyring-base64:${Buffer.from(contents, 'utf8').toString('base64')}`;
}

export function readGoogleIdentityClaims(claims: unknown): AntigravityCredentialIdentity | null {
  if (!isRecord(claims) || typeof claims.sub !== 'string' || !claims.sub.trim()) {
    return null;
  }
  const email =
    claims.email_verified === true && typeof claims.email === 'string' && claims.email.trim()
      ? claims.email.trim()
      : null;
  return {
    issuer: 'https://accounts.google.com',
    subject: claims.sub.trim(),
    email,
  };
}

function readJwtGoogleIdentity(idToken: unknown): AntigravityCredentialIdentity | null {
  if (typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[1] || !/^[\w-]+$/.test(parts[1])) return null;
  try {
    const claims: unknown = JSON.parse(decodeUtf8Strict(Buffer.from(parts[1], 'base64url')));
    if (!isRecord(claims)) return null;
    const iss = typeof claims.iss === 'string' ? claims.iss : '';
    if (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') return null;
    return readGoogleIdentityClaims(claims);
  } catch {
    return null;
  }
}

/** Parses the JSON payload stored by `agy` in macOS Keychain (`service: gemini`, `account: antigravity`). */
export function parseAntigravityNativeCredential(contents: string): AntigravityNativeCredential {
  if (Buffer.byteLength(contents) > MAX_CREDENTIAL_BYTES) {
    throw new Error('Antigravity credentials could not be decoded.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw new Error('Antigravity credentials could not be decoded.');
  }
  if (!isRecord(parsed)) {
    throw new Error('Antigravity credentials could not be decoded.');
  }
  const legacy = !('token' in parsed) && !('auth_method' in parsed);
  const token = legacy ? parsed : parsed.token;
  const authMethod = typeof parsed.auth_method === 'string' ? parsed.auth_method : '';
  if (!isRecord(token) || typeof token.access_token !== 'string' || !token.access_token.trim()) {
    throw new Error('Antigravity credentials could not be decoded.');
  }
  return {
    contents,
    authMethod,
    identity: readJwtGoogleIdentity(parsed.id_token ?? token.id_token),
    accessToken: token.access_token.trim(),
    refreshToken: readStr(token.refresh_token),
  };
}

/** Validates Google OAuth sign-in URL printed by `agy acp --login`. */
export function parseAgyLoginLink(line: string): string | null {
  const link = line.trim();
  if (!link || link.length > MAX_URL_CHARS || /\s/.test(link)) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const one = (name: string): string =>
    url.searchParams.getAll(name).length === 1 ? (url.searchParams.get(name) ?? '') : '';
  const valid =
    url.origin === 'https://accounts.google.com' &&
    GOOGLE_AUTH_PATHS.has(url.pathname) &&
    !url.username &&
    !url.password &&
    !url.hash &&
    one('response_type') === 'code' &&
    one('redirect_uri') === AGY_LOGIN_REDIRECT &&
    /^\S{1,512}$/.test(one('state'));
  return valid ? link : null;
}

/** Validates user-pasted code or `https://antigravity.google/oauth-callback?...` URL for `agy acp --login` stdin. */
export function parseAgyLoginAnswer(pasted: string): string | null {
  const answer = pasted.trim();
  if (!answer || answer.length > MAX_URL_CHARS) return null;
  for (let i = 0; i < answer.length; i += 1) {
    const code = answer.charCodeAt(i);
    if (code < 32 || code === 127) return null;
  }
  try {
    const url = new URL(answer);
    return `${url.origin}${url.pathname}` === AGY_LOGIN_REDIRECT && url.searchParams.get('code')
      ? answer
      : null;
  } catch {
    return /\s/.test(answer) ? null : answer;
  }
}

export function classifyAgyLoginFailure(output: string): string {
  if (output.includes('SUBSCRIPTION_REQUIRED')) {
    return 'This Google account does not have an eligible Antigravity subscription.';
  }
  if (/onboarding failed|ineligible/i.test(output)) {
    return 'This Google account is not eligible for Antigravity CLI access.';
  }
  if (/invalid_grant/i.test(output)) {
    return 'Google rejected that auth code. Start sign-in again to get a fresh code.';
  }
  if (/access_denied|denied access|cancelled/i.test(output)) {
    return 'Google sign-in was not approved. Start sign-in again.';
  }
  return 'Google sign-in for Antigravity failed. Start sign-in again.';
}

/** Parses `agy -p /usage --output-format json` output into 5h session, weekly, and per-group buckets. */
export function parseAntigravityUsageStdout(stdout: string, nowMs = Date.now()): AntigravityAccountUsage | null {
  for (const rawLine of stdout.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(obj) || readStr(obj.status) !== 'SUCCESS') continue;
    const command = obj.command;
    if (!isRecord(command) || readStr(command.name) !== 'usage') continue;
    const data = command.data;
    if (!isRecord(data) || !Array.isArray(data.groups)) continue;

    const buckets: AntigravityQuotaBucket[] = [];
    for (const group of data.groups) {
      if (!isRecord(group)) continue;
      const groupName = readStr(group.name);
      if (!groupName || !Array.isArray(group.buckets)) continue;
      const enabled = group.buckets.filter(
        (b): b is Record<string, unknown> => isRecord(b) && b.disabled !== true,
      );
      for (const b of enabled) {
        const id = readStr(b.id);
        const fraction = b.remaining_fraction;
        if (!id || typeof fraction !== 'number' || !Number.isFinite(fraction)) continue;
        const usedPercent = Math.min(100, Math.max(0, Math.round((1 - fraction) * 100)));
        const win = readStr(b.window);
        const windowMinutes = win === 'weekly' ? 10_080 : win === '5h' ? 300 : 0;
        const winLabel = readStr(b.name);
        const resetRaw = readStr(b.reset_time);
        const resetMs = resetRaw ? Date.parse(resetRaw) : NaN;
        buckets.push({
          id,
          name: enabled.length > 1 && winLabel ? `${groupName} · ${winLabel}` : groupName,
          group: groupName,
          windowMinutes,
          usedPercent,
          resetsAt: Number.isFinite(resetMs) ? resetMs : null,
        });
      }
    }

    const pickMostConstrained = (minutes: number): AiQuotaWindow | null => {
      const matching = buckets.filter((b) => b.windowMinutes === minutes);
      if (matching.length === 0) return null;
      const worst = matching.reduce((acc, cur) => (cur.usedPercent > acc.usedPercent ? cur : acc));
      return {
        limit: 100,
        remaining: Math.max(0, 100 - worst.usedPercent),
        usedPercent: worst.usedPercent,
        resetsAt: worst.resetsAt,
      };
    };

    return {
      session: pickMostConstrained(300),
      weekly: pickMostConstrained(10_080),
      buckets,
      updatedAt: nowMs,
      error: null,
    };
  }
  return null;
}

function runSecurity(args: readonly string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', [...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    child.stdin.on('error', () => {
      /* The close event reports early child termination. */
    });
    const killChild = killProcessTree(child);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChild();
      reject(new Error('macOS Keychain command timed out.'));
    }, KEYCHAIN_TIMEOUT_MS);
    timer.unref();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < MAX_CREDENTIAL_BYTES) {
        stdout += chunk.slice(0, MAX_CREDENTIAL_BYTES - stdout.length);
      }
    });
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 8_192) stderr += chunk.slice(0, 8_192 - stderr.length);
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (input !== undefined) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

export function createMacOSAntigravityKeychainBackend(
  target: { service: string; account: string } = ANTIGRAVITY_KEYCHAIN_TARGET,
): AntigravityCredentialBackend {
  return {
    async read(): Promise<AntigravityNativeCredential | null> {
      if (process.platform !== 'darwin') return null;
      const res = await runSecurity([
        'find-generic-password',
        '-s',
        target.service,
        '-a',
        target.account,
        '-w',
      ]);
      if (res.code === 44) return null;
      if (res.code !== 0) {
        throw new Error('Could not read the Antigravity macOS Keychain item.');
      }
      return parseAntigravityNativeCredential(decodeAntigravityKeychainValue(res.stdout));
    },
    async write(contents: string): Promise<void> {
      if (process.platform !== 'darwin') {
        throw new Error('Antigravity Keychain switching is only available on macOS.');
      }
      parseAntigravityNativeCredential(contents);
      const encoded = encodeAntigravityKeychainValue(contents);
      const input = `add-generic-password -U -s "${target.service}" -a "${target.account}" -w ${encoded}\n`;
      if (Buffer.byteLength(input) > 4096) {
        throw new Error('Antigravity credentials exceed the macOS Keychain interactive command limit.');
      }
      const res = await runSecurity(['-i'], input);
      if (res.code !== 0) {
        throw new Error('Could not update the Antigravity macOS Keychain item.');
      }
      const verify = await this.read();
      if (verify?.contents !== contents) {
        throw new Error('Antigravity Keychain update could not be verified.');
      }
    },
  };
}

export async function fetchGoogleUserInfoIdentity(
  accessToken: string,
  fetchFn: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<AntigravityCredentialIdentity> {
  let response: Response;
  try {
    response = await fetchFn(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error('Could not reach Google to identify the Antigravity account.');
  }
  if (!response.ok) {
    throw new Error(
      response.status === 401
        ? 'Google rejected the current Antigravity token. Sign in again with Antigravity.'
        : 'Google did not confirm the signed-in Antigravity account.',
    );
  }
  const json: unknown = await response.json();
  const identity = readGoogleIdentityClaims(json);
  if (!identity) {
    throw new Error('Google userinfo response did not contain a verified account identity.');
  }
  return identity;
}

export function fetchLiveAntigravityUsageCli(executable: string): Promise<AntigravityAccountUsage> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      PATH: buildCliRuntimePath(executable, process.env.PATH),
    };
    execFile(
      executable,
      ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'],
      { env, timeout: USAGE_TIMEOUT_MS, maxBuffer: 512 * 1024 },
      (error, stdout, stderr) => {
        const parsed = parseAntigravityUsageStdout(stdout);
        if (parsed) {
          resolve(parsed);
          return;
        }
        const combined = `${stdout}\n${stderr}`;
        if (/sign[ -]?in|login|unauthenticated|401/i.test(combined)) {
          reject(new Error('Antigravity is not signed in. Sign in with Google first.'));
          return;
        }
        reject(new Error(error ? `Could not read Antigravity usage: ${error.message}` : 'Antigravity did not return usage quota data.'));
      },
    );
  });
}

function matchesNativeCredential(
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
): boolean {
  if (current.identity && account.subject) {
    return account.subject === current.identity.subject && account.authMethod === current.authMethod;
  }
  if (current.refreshToken && account.authMethod === current.authMethod) {
    try {
      if (parseAntigravityNativeCredential(account.credentials).refreshToken === current.refreshToken) {
        return true;
      }
    } catch {
      // Fall through to exact string comparison.
    }
  }
  return account.credentials === current.contents;
}

export interface AntigravityVaultDeps {
  vaultPath: string;
  encrypt: (plain: string) => Promise<string>;
  decrypt: (encoded: string) => Promise<string>;
  backend?: AntigravityCredentialBackend;
  lookupIdentity?: (accessToken: string) => Promise<AntigravityCredentialIdentity>;
  findAgyExecutable: () => string | null;
  fetchUsage?: (executable: string) => Promise<AntigravityAccountUsage>;
  now?: () => number;
}

/** Orca-aligned native Antigravity (`agy`) multi-account manager backed by encrypted Keychain snapshots. */
export class AntigravityAccountManager {
  private readonly vaultPath: string;
  private readonly encrypt: (plain: string) => Promise<string>;
  private readonly decrypt: (encoded: string) => Promise<string>;
  private readonly backend: AntigravityCredentialBackend;
  private readonly lookupIdentity: (accessToken: string) => Promise<AntigravityCredentialIdentity>;
  private readonly findAgyExecutable: () => string | null;
  private readonly fetchUsage: (executable: string) => Promise<AntigravityAccountUsage>;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: AntigravityVaultDeps) {
    this.vaultPath = deps.vaultPath;
    this.encrypt = deps.encrypt;
    this.decrypt = deps.decrypt;
    this.backend = deps.backend ?? createMacOSAntigravityKeychainBackend();
    this.lookupIdentity = deps.lookupIdentity ?? ((token) => fetchGoogleUserInfoIdentity(token));
    this.findAgyExecutable = deps.findAgyExecutable;
    this.fetchUsage = deps.fetchUsage ?? fetchLiveAntigravityUsageCli;
    this.now = deps.now ?? Date.now;
  }

  private serialize<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async readVault(): Promise<StoredAntigravityVault> {
    if (!existsSync(this.vaultPath)) {
      return { version: 1, accounts: [], selectedAccountId: null };
    }
    const raw = readFileSync(this.vaultPath, 'utf8');
    const plain = await this.decrypt(raw);
    const parsed: unknown = JSON.parse(plain);
    if (!isRecord(parsed) || !Array.isArray(parsed.accounts)) {
      throw new Error('Antigravity account vault is malformed.');
    }
    return {
      version: 1,
      accounts: parsed.accounts as StoredAntigravityAccount[],
      selectedAccountId: typeof parsed.selectedAccountId === 'string' ? parsed.selectedAccountId : null,
    };
  }

  private async writeVault(vault: StoredAntigravityVault): Promise<void> {
    mkdirSync(dirname(this.vaultPath), { recursive: true, mode: 0o700 });
    const encrypted = await this.encrypt(JSON.stringify(vault));
    const tmp = `${this.vaultPath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, encrypted, { mode: 0o600 });
    try {
      renameSync(tmp, this.vaultPath);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }

  private updateSnapshotIfChanged(
    vault: StoredAntigravityVault,
    current: AntigravityNativeCredential,
  ): boolean {
    const match = vault.accounts.find((entry) => matchesNativeCredential(entry, current));
    if (!match || match.credentials === current.contents) return false;
    match.credentials = current.contents;
    if (current.identity?.email) match.email = current.identity.email;
    match.updatedAt = this.now();
    return true;
  }

  private buildState(
    vault: StoredAntigravityVault,
    current: AntigravityNativeCredential | null,
    error: string | null = null,
  ): AntigravityAccountState {
    const active = current
      ? vault.accounts.find((entry) => matchesNativeCredential(entry, current))
      : undefined;
    return {
      cliInstalled: this.findAgyExecutable() !== null,
      accounts: vault.accounts.map((a) => ({
        id: a.id,
        email: a.email,
        subject: a.subject,
        authMethod: a.authMethod,
        active: active?.id === a.id,
        usage: a.usage,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      })),
      activeAccountId: active?.id ?? null,
      selectedAccountId: vault.selectedAccountId,
      currentAccount: current
        ? {
            email: current.identity?.email ?? active?.email ?? null,
            subject: current.identity?.subject ?? active?.subject ?? null,
            authMethod: current.authMethod,
          }
        : null,
      error,
    };
  }

  listAccounts(): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      try {
        const current = await this.backend.read();
        const vault = await this.readVault();
        if (current && this.updateSnapshotIfChanged(vault, current)) {
          await this.writeVault(vault);
        }
        return this.buildState(vault, current);
      } catch (err) {
        return {
          cliInstalled: this.findAgyExecutable() !== null,
          accounts: [],
          activeAccountId: null,
          selectedAccountId: null,
          currentAccount: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  }

  saveCurrentAccount(): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const current = await this.backend.read();
      if (!current) {
        throw new Error('Sign in with Antigravity (`agy`) first, then save the current account.');
      }
      const vault = await this.readVault();
      const existing = vault.accounts.find((entry) => matchesNativeCredential(entry, current));
      if (existing) {
        if (this.updateSnapshotIfChanged(vault, current) || vault.selectedAccountId !== existing.id) {
          vault.selectedAccountId = existing.id;
          await this.writeVault(vault);
        }
        return this.buildState(vault, current);
      }

      let identity = current.identity;
      if (!identity) {
        try {
          identity = await this.lookupIdentity(current.accessToken);
        } catch {
          // Keep null identity if offline, still preserving the snapshot by refresh token.
          identity = null;
        }
      }
      const identified: AntigravityNativeCredential = { ...current, identity };
      const timestamp = this.now();
      const matchAfterIdentity = vault.accounts.find((entry) => matchesNativeCredential(entry, identified));
      if (matchAfterIdentity) {
        matchAfterIdentity.credentials = identified.contents;
        matchAfterIdentity.email = identity?.email ?? matchAfterIdentity.email;
        matchAfterIdentity.subject = identity?.subject ?? matchAfterIdentity.subject;
        matchAfterIdentity.updatedAt = timestamp;
        vault.selectedAccountId = matchAfterIdentity.id;
      } else {
        const id = `agy_${randomUUID().slice(0, 8)}`;
        vault.accounts.push({
          id,
          email: identity?.email ?? null,
          subject: identity?.subject ?? null,
          authMethod: identified.authMethod,
          credentials: identified.contents,
          usage: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        vault.selectedAccountId = id;
      }
      await this.writeVault(vault);
      return this.buildState(vault, identified);
    });
  }

  selectAccount(accountId: string): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const current = await this.backend.read();
      const vault = await this.readVault();
      if (current && this.updateSnapshotIfChanged(vault, current)) {
        await this.writeVault(vault);
      }
      const target = vault.accounts.find((entry) => entry.id === accountId);
      if (!target) {
        throw new Error('Antigravity account was not found.');
      }
      const switching = !current || !matchesNativeCredential(target, current);
      if (switching) {
        await this.backend.write(target.credentials);
      }
      const readback = await this.backend.read();
      if (!readback || !matchesNativeCredential(target, readback)) {
        throw new Error('Antigravity account switch could not be verified in Keychain.');
      }
      vault.selectedAccountId = target.id;
      this.updateSnapshotIfChanged(vault, readback);
      await this.writeVault(vault);
      return this.buildState(vault, readback);
    });
  }

  removeAccount(accountId: string): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const current = await this.backend.read();
      const vault = await this.readVault();
      const target = vault.accounts.find((entry) => entry.id === accountId);
      if (!target) {
        throw new Error('Antigravity account was not found.');
      }
      if (current && matchesNativeCredential(target, current)) {
        throw new Error('Switch Antigravity to another account before removing the active one.');
      }
      vault.accounts = vault.accounts.filter((entry) => entry.id !== accountId);
      if (vault.selectedAccountId === accountId) {
        vault.selectedAccountId = null;
      }
      await this.writeVault(vault);
      return this.buildState(vault, current);
    });
  }

  refreshUsage(): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const executable = this.findAgyExecutable();
      if (!executable) {
        throw new Error('Antigravity CLI (`agy`) is not installed.');
      }
      const current = await this.backend.read();
      if (!current) {
        throw new Error('Sign in with Antigravity before reading quota.');
      }
      const usage = await this.fetchUsage(executable);
      const vault = await this.readVault();
      const after = await this.backend.read();
      const match = after ? vault.accounts.find((entry) => matchesNativeCredential(entry, after)) : undefined;
      if (match) {
        match.usage = usage;
        match.updatedAt = this.now();
        await this.writeVault(vault);
      }
      return this.buildState(vault, after ?? current);
    });
  }
}

export function defaultAntigravityVaultPath(userDataDir: string): string {
  return join(userDataDir, 'antigravity-accounts.vault');
}
