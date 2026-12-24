import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  classifyAgyLoginFailure,
  parseAgyLoginAnswer,
  parseAgyLoginLink,
} from './antigravityAccounts.js';
import { buildCliRuntimePath, killProcessTree } from '../cli/process.js';
import type { AiQuotaWindow, CliLoginProvider, CliLoginSessionState } from '../../../../shared/ipc/ai.js';

const ACTIVE_CLAUDE_SERVICE = 'Claude Code-credentials';
const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const KEYCHAIN_ACCOUNT_PATTERN = /^[a-zA-Z0-9._-]+$/;
const CLAUDE_FALLBACK_USER = 'claude-code-user';
const BROWSER_HELPER_NAME = '.brain-sign-in-browser';
const LINK_POLL_MS = 250;
const LOGIN_TIMEOUT_MS = 300_000;
const MAX_LINE_BUFFER_BYTES = 1_048_576;

/** All Anthropic auth environment variables that can hijack Claude OAuth sign-in or execution. */
export const CLAUDE_CONFLICTING_AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getKeychainUser(): string {
  try {
    const user = process.env.USER || process.env.USERNAME || userInfo().username;
    return KEYCHAIN_ACCOUNT_PATTERN.test(user) ? user : CLAUDE_FALLBACK_USER;
  } catch {
    return CLAUDE_FALLBACK_USER;
  }
}

/** Matches Claude Code 2.1+ macOS Keychain naming (`Claude Code-credentials-<sha256[:8]>`). */
export function claudeKeychainService(configDir?: string): string {
  if (!configDir) return ACTIVE_CLAUDE_SERVICE;
  const suffix = createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8);
  return `${ACTIVE_CLAUDE_SERVICE}-${suffix}`;
}

export function claudeConfigDirKeychainAliases(configDir: string): string[] {
  const aliases = [configDir];
  const missing: string[] = [];
  let cursor = configDir;
  for (let depth = 0; depth < 16; depth += 1) {
    try {
      const canonical = join(realpathSync(cursor), ...missing);
      if (canonical !== configDir && !aliases.includes(canonical)) {
        aliases.push(canonical);
      }
      break;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') break;
      try {
        lstatSync(cursor);
        break;
      } catch {
        // Missing segment — walk up to parent.
      }
      const parent = dirname(cursor);
      if (parent === cursor) break;
      missing.unshift(basename(cursor));
      cursor = parent;
    }
  }
  return aliases;
}

function execSecurity(args: readonly string[], timeoutMs = 3_000): Promise<string | null> {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') {
      resolve(null);
      return;
    }
    execFile('/usr/bin/security', [...args], { timeout: timeoutMs }, (error, stdout) => {
      if (error) {
        resolve(null);
        return;
      }
      const trimmed = stdout.trim();
      resolve(trimmed || null);
    });
  });
}

export interface ClaudeOAuthCredentialReading {
  accessToken: string | null;
  hasRefreshToken: boolean;
  planLabel: string | null;
  source: 'keychain' | 'credentials-file' | 'none';
}

export function parseClaudeOAuthCredentialsJson(
  raw: string,
  source: 'keychain' | 'credentials-file',
): ClaudeOAuthCredentialReading {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.claudeAiOauth)) {
      return { accessToken: null, hasRefreshToken: false, planLabel: null, source: 'none' };
    }
    const oauth = parsed.claudeAiOauth;
    const accessToken =
      typeof oauth.accessToken === 'string' && oauth.accessToken.trim()
        ? oauth.accessToken.trim()
        : null;
    const hasRefreshToken =
      typeof oauth.refreshToken === 'string' && oauth.refreshToken.trim().length > 0;
    const sub = typeof oauth.subscriptionType === 'string' ? oauth.subscriptionType.trim() : '';
    const tier = typeof oauth.rateLimitTier === 'string' ? oauth.rateLimitTier.trim() : '';
    let planLabel: string | null = null;
    if (sub) {
      const mult = /(?:^|_)max_(\d+x)$/i.exec(tier)?.[1];
      planLabel =
        sub.toLowerCase() === 'max' && mult
          ? `Claude Max ${mult.toLowerCase()}`
          : `Claude ${sub.charAt(0).toUpperCase()}${sub.slice(1)}`;
    }
    return { accessToken, hasRefreshToken, planLabel, source };
  } catch {
    return { accessToken: null, hasRefreshToken: false, planLabel: null, source: 'none' };
  }
}

/** Reads Claude Code OAuth credentials from scoped macOS Keychain or `.credentials.json`. */
export async function readClaudeOAuthCredentials(
  configDir?: string,
  options?: { unsuffixedFallback?: boolean },
): Promise<ClaudeOAuthCredentialReading> {
  const user = getKeychainUser();
  if (process.platform === 'darwin') {
    if (configDir) {
      for (const alias of claudeConfigDirKeychainAliases(configDir)) {
        const raw = await execSecurity([
          'find-generic-password',
          '-s',
          claudeKeychainService(alias),
          '-a',
          user,
          '-w',
        ]);
        if (raw) {
          const parsed = parseClaudeOAuthCredentialsJson(raw, 'keychain');
          if (parsed.accessToken || parsed.hasRefreshToken) return parsed;
        }
      }
    }
    if (!configDir || options?.unsuffixedFallback) {
      const raw = await execSecurity([
        'find-generic-password',
        '-s',
        ACTIVE_CLAUDE_SERVICE,
        '-a',
        user,
        '-w',
      ]);
      if (raw) {
        const parsed = parseClaudeOAuthCredentialsJson(raw, 'keychain');
        if (parsed.accessToken || parsed.hasRefreshToken) return parsed;
      }
    }
  }

  const credFile = join(configDir ?? join(homedir(), '.claude'), '.credentials.json');
  if (existsSync(credFile)) {
    try {
      const raw = readFileSync(credFile, 'utf8');
      const parsed = parseClaudeOAuthCredentialsJson(raw, 'credentials-file');
      if (parsed.accessToken || parsed.hasRefreshToken) return parsed;
    } catch {
      // Ignore unreadable credentials file.
    }
  }
  return { accessToken: null, hasRefreshToken: false, planLabel: null, source: 'none' };
}

/** Removes scoped macOS Keychain items for a deleted isolated Claude profile. */
export async function deleteClaudeKeychainCredentials(configDir: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  for (const alias of claudeConfigDirKeychainAliases(configDir)) {
    const service = claudeKeychainService(alias);
    for (let i = 0; i < 3; i += 1) {
      const ok = await execSecurity(['delete-generic-password', '-s', service]);
      if (ok === null) break;
    }
  }
}

function parseClaudeUsageWindow(raw: unknown): AiQuotaWindow | null {
  if (!isRecord(raw)) return null;
  const pctRaw =
    typeof raw.utilization === 'number'
      ? raw.utilization
      : typeof raw.used_percentage === 'number'
        ? raw.used_percentage
        : null;
  if (pctRaw === null || !Number.isFinite(pctRaw)) return null;
  const usedPercent = Math.min(100, Math.max(0, Math.round(pctRaw)));
  let resetsAt: number | null = null;
  if (typeof raw.resets_at === 'string') {
    const ms = Date.parse(raw.resets_at);
    if (Number.isFinite(ms)) resetsAt = ms;
  } else if (typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at)) {
    resetsAt = raw.resets_at > 1e12 ? raw.resets_at : raw.resets_at * 1000;
  }
  return {
    limit: 100,
    remaining: Math.max(0, 100 - usedPercent),
    usedPercent,
    resetsAt,
  };
}

/** Fetches live Claude Pro/Max 5-hour session & 7-day weekly OAuth usage quotas (Orca-compatible). */
export async function fetchClaudeOAuthUsage(
  accessToken: string,
  fetchFn: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<{ session: AiQuotaWindow | null; weekly: AiQuotaWindow | null }> {
  const response = await fetchFn(CLAUDE_OAUTH_USAGE_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': 'claude-code/2.1.0',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Claude usage endpoint returned HTTP ${String(response.status)}.`);
  }
  const data: unknown = await response.json();
  if (!isRecord(data)) return { session: null, weekly: null };
  return {
    session: parseClaudeUsageWindow(data.five_hour),
    weekly: parseClaudeUsageWindow(data.seven_day),
  };
}

/** Validates a Claude OAuth browser sign-in URL captured via `BROWSER` helper. */
export function isClaudeLocalSignInLink(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'claude.ai' || url.hostname === 'claude.com') &&
      redirect.protocol === 'http:' &&
      (redirect.hostname === 'localhost' || redirect.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

/** Extracts Codex OAuth browser URL from `codex login` output. */
export function parseCodexLoginAuthUrl(text: string): string | null {
  const match = /https:\/\/auth\.openai\.com\/[^\s"'<>]+/i.exec(text);
  if (!match?.[0]) return null;
  try {
    const url = new URL(match[0]);
    return url.protocol === 'https:' && url.hostname === 'auth.openai.com' ? url.toString() : null;
  } catch {
    return null;
  }
}

function prepareBrowserInterceptor(dir: string): {
  helperPath: string;
  linkPath: string;
  dispose: () => void;
} {
  const helperPath = join(dir, BROWSER_HELPER_NAME);
  const linkPath = `${helperPath}.link`;
  const dispose = (): void => {
    for (const p of [helperPath, linkPath, `${helperPath}.tmp`]) {
      try {
        rmSync(p, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  };
  dispose();
  const script = '#!/bin/sh\nprintf \'%s\' "$1" > "$0.tmp" && mv "$0.tmp" "$0.link"\n';
  writeFileSync(helperPath, script, { mode: 0o700 });
  return { helperPath, linkPath, dispose };
}

function stripConflictingEnv(
  base: NodeJS.ProcessEnv,
  unsetKeys: readonly string[],
  stripCustomAuthHeaders = false,
): Record<string, string> {
  const unset = new Set(unsetKeys);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || unset.has(k)) continue;
    if (
      stripCustomAuthHeaders &&
      k === 'ANTHROPIC_CUSTOM_HEADERS' &&
      /authorization|x-api-key|api-key|bearer/i.test(v)
    ) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

interface ActiveLoginFlow {
  state: CliLoginSessionState;
  child: ChildProcess | null;
  killChild: (() => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
  pollInterval: ReturnType<typeof setInterval> | null;
  cleanup: () => void;
  answered: boolean;
}

export interface CliLoginManagerDeps {
  openExternalUrl: (url: string) => Promise<void>;
  openPath?: (filePath: string) => Promise<string>;
}

/** Manages Orca-style in-app browser OAuth sign-ins for Claude Code, Antigravity (`agy`), Codex, and Gemini CLI. */
export class CliLoginManager {
  private readonly deps: CliLoginManagerDeps;
  private active: ActiveLoginFlow | null = null;
  private lastSettled: CliLoginSessionState | null = null;

  constructor(deps: CliLoginManagerDeps) {
    this.deps = deps;
  }

  getState(): CliLoginSessionState | null {
    if (this.active) return { ...this.active.state };
    return this.lastSettled ? { ...this.lastSettled } : null;
  }

  cancel(flowId?: string): CliLoginSessionState | null {
    const current = this.active;
    if (!current) return this.getState();
    if (flowId && current.state.flowId !== flowId) return this.getState();
    current.state = { ...current.state, phase: 'cancelled', error: null };
    this.teardownActive(current, true);
    return this.getState();
  }

  private teardownActive(flow: ActiveLoginFlow, killChild: boolean): void {
    if (flow.timer) {
      clearTimeout(flow.timer);
      flow.timer = null;
    }
    if (flow.pollInterval) {
      clearInterval(flow.pollInterval);
      flow.pollInterval = null;
    }
    if (killChild && flow.killChild) {
      flow.killChild();
    } else if (killChild && flow.child && flow.child.exitCode === null) {
      try {
        flow.child.kill('SIGTERM');
      } catch {
        // Ignore already exited child.
      }
    }
    flow.killChild = null;
    try {
      flow.cleanup();
    } catch {
      // Ignore cleanup errors.
    }
    this.lastSettled = { ...flow.state };
    if (this.active === flow) {
      this.active = null;
    }
  }

  private startFlow(
    provider: CliLoginProvider,
    accountId: string | null,
    needsCode: boolean,
    command: string,
  ): ActiveLoginFlow {
    if (this.active) {
      this.cancel();
    }
    const flow: ActiveLoginFlow = {
      state: {
        flowId: randomUUID(),
        provider,
        accountId,
        phase: 'starting',
        url: null,
        needsCode,
        error: null,
        command,
      },
      child: null,
      killChild: null,
      timer: null,
      pollInterval: null,
      cleanup: () => undefined,
      answered: false,
    };
    this.active = flow;
    this.lastSettled = null;
    flow.timer = setTimeout(() => {
      if (this.active !== flow) return;
      flow.state = {
        ...flow.state,
        phase: 'failed',
        error: 'Sign-in timed out before completing. Try again.',
      };
      this.teardownActive(flow, true);
    }, LOGIN_TIMEOUT_MS);
    flow.timer.unref();
    return flow;
  }

  /** Spawns `claude auth login --claudeai` directly with BROWSER interceptor & open stdin (Orca flow). */
  startClaudeLogin(params: {
    accountId: string;
    configDir: string;
    executable: string;
    copyLink?: boolean;
    onSuccess: () => Promise<void>;
  }): CliLoginSessionState {
    const command = `CLAUDE_CONFIG_DIR='${params.configDir}' '${params.executable}' auth login --claudeai`;
    const flow = this.startFlow('anthropic', params.accountId, false, command);
    const browser = prepareBrowserInterceptor(params.configDir);
    flow.cleanup = browser.dispose;

    const env = stripConflictingEnv(process.env, CLAUDE_CONFLICTING_AUTH_ENV_VARS, true);
    env.CLAUDE_CONFIG_DIR = params.configDir;
    env.BROWSER = browser.helperPath;
    env.PATH = buildCliRuntimePath(params.executable, env.PATH);

    // Keep stdin open (`pipe`) so Claude's local OAuth callback server stays alive until browser returns.
    const child = spawn(params.executable, ['auth', 'login', '--claudeai'], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    flow.child = child;
    flow.killChild = killProcessTree(child);

    let stdoutTail = '';
    let stderrTail = '';
    const checkDenied = (text: string): void => {
      if (/access_denied|sign-?in (?:was )?denied|login (?:was )?denied/i.test(text)) {
        if (this.active === flow) {
          flow.state = { ...flow.state, phase: 'failed', error: 'Claude sign-in was denied. Try again.' };
          this.teardownActive(flow, true);
        }
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutTail = `${stdoutTail}${chunk.toString('utf8')}`.slice(-MAX_LINE_BUFFER_BYTES);
      checkDenied(stdoutTail.slice(-4_000));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-MAX_LINE_BUFFER_BYTES);
      checkDenied(stderrTail.slice(-4_000));
    });
    child.stdin.on('error', () => undefined);

    flow.pollInterval = setInterval(() => {
      if (this.active !== flow || flow.state.url) return;
      if (!existsSync(browser.linkPath)) return;
      try {
        const captured = readFileSync(browser.linkPath, 'utf8').trim();
        if (captured && isClaudeLocalSignInLink(captured)) {
          flow.state = { ...flow.state, phase: 'waiting', url: captured };
          if (flow.pollInterval) {
            clearInterval(flow.pollInterval);
            flow.pollInterval = null;
          }
          if (!params.copyLink) {
            void this.deps.openExternalUrl(captured).catch(() => undefined);
          }
        }
      } catch {
        // Ignore mid-write read error.
      }
    }, LINK_POLL_MS);
    flow.pollInterval.unref();

    child.once('error', (err) => {
      if (this.active !== flow) return;
      flow.state = { ...flow.state, phase: 'failed', error: `Could not launch Claude CLI: ${err.message}` };
      this.teardownActive(flow, false);
    });
    child.once('close', (code) => {
      if (this.active !== flow) return;
      if (code === 0) {
        flow.state = { ...flow.state, phase: 'verifying' };
        void params
          .onSuccess()
          .then(() => {
            if (this.active !== flow) return;
            flow.state = { ...flow.state, phase: 'signedIn', error: null };
            this.teardownActive(flow, false);
          })
          .catch((err: unknown) => {
            if (this.active !== flow) return;
            flow.state = {
              ...flow.state,
              phase: 'failed',
              error: err instanceof Error ? err.message : 'Claude login finished, but verification failed.',
            };
            this.teardownActive(flow, false);
          });
      } else {
        const combined = `${stdoutTail.slice(-4_000)}\n${stderrTail.slice(-4_000)}`.trim();
        const cleanErr = combined || `Claude sign-in exited with code ${String(code ?? 1)}.`;
        flow.state = { ...flow.state, phase: 'failed', error: cleanErr.slice(-300) };
        this.teardownActive(flow, false);
      }
    });

    return { ...flow.state };
  }

  /** Spawns `agy acp --login` directly, publishes Google OAuth URL, and accepts code via `submitCode` (Orca flow). */
  startAntigravityLogin(params: {
    executable: string;
    copyLink?: boolean;
    onSuccess: () => Promise<void>;
  }): CliLoginSessionState {
    const command = `'${params.executable}' acp --login`;
    const flow = this.startFlow('antigravity', null, true, command);

    const env = stripConflictingEnv(process.env, ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], false);
    env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
    env.PATH = buildCliRuntimePath(params.executable, env.PATH);

    const child = spawn(params.executable, ['acp', '--login'], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    flow.child = child;
    flow.killChild = killProcessTree(child);

    let tail = '';
    const createStreamLineHandler = (): ((chunk: Buffer) => void) => {
      let pending = '';
      return (chunk: Buffer): void => {
        const text = chunk.toString('utf8');
        tail = `${tail}${text}`.slice(-4_000);
        pending += text;
        if (pending.length > MAX_LINE_BUFFER_BYTES) {
          pending = pending.slice(-MAX_LINE_BUFFER_BYTES);
        }
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const link = parseAgyLoginLink(line);
          if (link && this.active === flow && !flow.state.url) {
            flow.state = { ...flow.state, phase: 'waiting', url: link };
            if (!params.copyLink) {
              void this.deps.openExternalUrl(link).catch(() => undefined);
            }
          }
        }
      };
    };
    child.stdout.on('data', createStreamLineHandler());
    child.stderr.on('data', createStreamLineHandler());
    child.stdin.on('error', () => undefined);

    child.once('error', (err) => {
      if (this.active !== flow) return;
      flow.state = { ...flow.state, phase: 'failed', error: `Could not launch Antigravity CLI: ${err.message}` };
      this.teardownActive(flow, false);
    });
    child.once('close', (code) => {
      if (this.active !== flow) return;
      if (code === 0) {
        flow.state = { ...flow.state, phase: 'verifying' };
        void params
          .onSuccess()
          .then(() => {
            if (this.active !== flow) return;
            flow.state = { ...flow.state, phase: 'signedIn', error: null };
            this.teardownActive(flow, false);
          })
          .catch((err: unknown) => {
            if (this.active !== flow) return;
            flow.state = {
              ...flow.state,
              phase: 'failed',
              error: err instanceof Error ? err.message : 'Antigravity login finished, but saving account failed.',
            };
            this.teardownActive(flow, false);
          });
      } else {
        flow.state = { ...flow.state, phase: 'failed', error: classifyAgyLoginFailure(tail) };
        this.teardownActive(flow, false);
      }
    });

    return { ...flow.state };
  }

  /** Hands the pasted Google auth code (or callback URL) to the running `agy acp --login` stdin. */
  submitCode(flowId: string, pasted: string): CliLoginSessionState {
    const flow = this.active;
    if (!flow || flow.state.flowId !== flowId || flow.state.provider !== 'antigravity') {
      throw new Error('This Antigravity sign-in is no longer active.');
    }
    if (flow.answered) {
      throw new Error('Code was already sent. Waiting for Antigravity to verify…');
    }
    if (flow.state.phase !== 'waiting' || !flow.child?.stdin) {
      throw new Error('Wait for the Google sign-in link before pasting the code.');
    }
    const answer = parseAgyLoginAnswer(pasted);
    if (!answer) {
      throw new Error(
        'Paste the code Google shows after signing in, or the full https://antigravity.google/oauth-callback URL.',
      );
    }
    flow.answered = true;
    flow.child.stdin.end(`${answer}\n`);
    flow.state = { ...flow.state, phase: 'verifying', error: null };
    return { ...flow.state };
  }

  /** Spawns `codex login` directly with `CODEX_HOME`, capturing its browser OAuth URL (Orca flow). */
  startCodexLogin(params: {
    accountId: string;
    configDir: string;
    executable: string;
    copyLink?: boolean;
    onSuccess: () => Promise<void>;
  }): CliLoginSessionState {
    const command = `CODEX_HOME='${params.configDir}' '${params.executable}' login`;
    const flow = this.startFlow('openai', params.accountId, false, command);

    const env = stripConflictingEnv(process.env, ['OPENAI_API_KEY'], false);
    env.CODEX_HOME = params.configDir;
    env.PATH = buildCliRuntimePath(params.executable, env.PATH);

    const child = spawn(params.executable, ['login'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    flow.child = child;
    flow.killChild = killProcessTree(child);

    let stdoutBuf = '';
    let stderrBuf = '';
    const checkCodexUrl = (buf: string): void => {
      if (this.active === flow && !flow.state.url) {
        const url = parseCodexLoginAuthUrl(buf);
        if (url) {
          flow.state = { ...flow.state, phase: 'waiting', url };
          if (!params.copyLink) {
            void this.deps.openExternalUrl(url).catch(() => undefined);
          }
        }
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf = `${stdoutBuf}${chunk.toString('utf8')}`.slice(-MAX_LINE_BUFFER_BYTES);
      checkCodexUrl(stdoutBuf.slice(-4_000));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf = `${stderrBuf}${chunk.toString('utf8')}`.slice(-MAX_LINE_BUFFER_BYTES);
      checkCodexUrl(stderrBuf.slice(-4_000));
    });

    child.once('error', (err) => {
      if (this.active !== flow) return;
      flow.state = { ...flow.state, phase: 'failed', error: `Could not launch Codex CLI: ${err.message}` };
      this.teardownActive(flow, false);
    });
    child.once('close', (code) => {
      if (this.active !== flow) return;
      if (code === 0) {
        flow.state = { ...flow.state, phase: 'verifying' };
        void params
          .onSuccess()
          .then(() => {
            if (this.active !== flow) return;
            flow.state = { ...flow.state, phase: 'signedIn', error: null };
            this.teardownActive(flow, false);
          })
          .catch((err: unknown) => {
            if (this.active !== flow) return;
            flow.state = {
              ...flow.state,
              phase: 'failed',
              error: err instanceof Error ? err.message : 'Codex login verification failed.',
            };
            this.teardownActive(flow, false);
          });
      } else {
        const combined = `${stdoutBuf.slice(-4_000)}\n${stderrBuf.slice(-4_000)}`.trim();
        const cleanErr = combined || `Codex login exited with code ${String(code ?? 1)}.`;
        flow.state = { ...flow.state, phase: 'failed', error: cleanErr.slice(-300) };
        this.teardownActive(flow, false);
      }
    });

    return { ...flow.state };
  }

  /** Launches Gemini CLI interactive Google Auth (gauth) and watches `oauth_creds.json` for automatic completion. */
  async startGeminiCliLogin(params: {
    accountId: string;
    configDir: string;
    scriptPath: string;
    command: string;
    isSignedIn: () => boolean;
  }): Promise<CliLoginSessionState> {
    const flow = this.startFlow('gemini', params.accountId, false, params.command);
    if (this.deps.openPath) {
      const openErr = await this.deps.openPath(params.scriptPath);
      if (openErr) {
        flow.state = { ...flow.state, phase: 'failed', error: `Could not open Terminal: ${openErr}` };
        this.teardownActive(flow, false);
        return this.getState() ?? flow.state;
      }
    }
    flow.state = { ...flow.state, phase: 'waiting' };
    flow.pollInterval = setInterval(() => {
      if (this.active !== flow) return;
      if (params.isSignedIn()) {
        flow.state = { ...flow.state, phase: 'signedIn', error: null };
        this.teardownActive(flow, false);
      }
    }, 1_000);
    flow.pollInterval.unref();
    return { ...flow.state };
  }
}
