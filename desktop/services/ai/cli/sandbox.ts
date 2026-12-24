import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { CliAgentId, CliPermissionMode } from '../../../../shared/ipc/cli.js';

const SEATBELT_BIN = '/usr/bin/sandbox-exec';

export interface SeatbeltProfileOptions {
  cwd: string;
  permissionMode: CliPermissionMode;
  agent?: CliAgentId;
  extraWritablePaths?: readonly string[];
  denyNetwork?: boolean;
  homeDir?: string;
  tempDir?: string;
}

export interface SandboxCommandSpec {
  executable: string;
  args: string[];
  sandboxed: boolean;
  profile?: string;
}

let cachedAvailability: boolean | null = null;

/** Escapes a filesystem path for an SBPL `(subpath "...")` / `(literal "...")` string. */
export function escapeSbplString(raw: string): string {
  if (raw.includes('\0') || raw.includes('\n') || raw.includes('\r')) {
    throw new Error('Unsafe control character in sandbox path.');
  }
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function resolveRealOrAbs(target: string): string {
  const abs = resolve(target);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

const MAX_GIT_COMMON_DIR_CACHE = 64;
const gitCommonDirCache = new Map<string, string | null>();

/** Resolves the git common directory (if `cwd` is a linked worktree) so git metadata writes stay allowed. */
export function resolveWorktreeGitCommonDir(cwd: string): string | null {
  const key = resolveRealOrAbs(cwd);
  if (gitCommonDirCache.has(key)) {
    const cached = gitCommonDirCache.get(key) ?? null;
    gitCommonDirCache.delete(key);
    gitCommonDirCache.set(key, cached);
    return cached;
  }
  let resolved: string | null;
  try {
    const out = execFileSync('git', ['-C', key, 'rev-parse', '--git-common-dir'], {
      timeout: 1_500,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    resolved = out ? resolveRealOrAbs(resolve(key, out)) : null;
  } catch {
    resolved = null;
  }
  if (gitCommonDirCache.size >= MAX_GIT_COMMON_DIR_CACHE) {
    const oldest = gitCommonDirCache.keys().next().value;
    if (oldest !== undefined) gitCommonDirCache.delete(oldest);
  }
  gitCommonDirCache.set(key, resolved);
  return resolved;
}

export function getWorktreeGitCommonDirCacheSize(): number {
  return gitCommonDirCache.size;
}

const CLI_STATE_SUBDIRS: readonly string[] = [
  '.claude',
  '.claude.json',
  '.kimi',
  '.kimi-code',
  '.codex',
  '.gemini',
  '.antigravity',
  '.config/opencode',
  '.local/share/opencode',
  '.local/state/opencode',
  '.cache',
  '.npm',
  '.pnpm-store',
  'Library/Caches',
  'Library/Logs',
];

const SENSITIVE_HOME_SUBDIRS: readonly string[] = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
];

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    if (!raw) continue;
    const normalized = resolveRealOrAbs(raw);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
    const abs = resolve(raw);
    if (!seen.has(abs)) {
      seen.add(abs);
      out.push(abs);
    }
  }
  return out;
}

/**
 * Generates a macOS Seatbelt (SBPL) profile enforcing Brain's permission mode at the OS kernel level.
 *
 * - `read-only`: denies all writes inside the workspace and user home outside temp/CLI state.
 * - `ask` / `workspace-write`: confines file writes strictly to the assigned workspace (plus worktree
 *   git metadata, temp dirs, and CLI auth/session state) so rogue commands cannot alter unrelated repos.
 * - Always blocks reading high-sensitivity credential folders (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`).
 * - `full-access` returns `null` (caller runs unsandboxed by design).
 */
export function buildSeatbeltProfile(options: SeatbeltProfileOptions): string | null {
  if (options.permissionMode === 'full-access') return null;

  const home = resolveRealOrAbs(options.homeDir ?? homedir());
  const tmp = resolveRealOrAbs(options.tempDir ?? tmpdir());
  const cwd = resolveRealOrAbs(options.cwd);

  const writableSubpaths: string[] = [
    '/tmp',
    '/private/tmp',
    '/private/var/folders',
    tmp,
    ...CLI_STATE_SUBDIRS.map((rel) => join(home, rel)),
    ...(options.extraWritablePaths ?? []),
  ];

  if (options.permissionMode === 'workspace-write' || options.permissionMode === 'ask') {
    writableSubpaths.push(cwd);
    const gitCommon = resolveWorktreeGitCommonDir(cwd);
    if (gitCommon) writableSubpaths.push(gitCommon);
  }

  const dedupedWritable = uniquePaths(writableSubpaths);
  const sensitiveReadDenied = uniquePaths(SENSITIVE_HOME_SUBDIRS.map((rel) => join(home, rel)));

  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    '',
    '; Block reads to sensitive user credential directories.',
    ...sensitiveReadDenied.map((dir) => `(deny file-read* (subpath "${escapeSbplString(dir)}"))`),
    '',
    '; Deny all filesystem writes by default, then allowlist strictly scoped paths.',
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx") (literal "/dev/dtracehelper"))',
    '(allow file-write* (regex #"^/dev/ttys[0-9]+$"))',
    ...dedupedWritable.map((dir) => `(allow file-write* (subpath "${escapeSbplString(dir)}"))`),
  ];

  if (options.denyNetwork) {
    lines.push('', '; Deny outbound network traffic when offline mode is enabled.', '(deny network-outbound)');
  }

  return `${lines.join('\n')}\n`;
}

/** Probes once whether macOS `sandbox-exec` can apply a profile in the current host environment. */
export function isSeatbeltAvailable(forceRefresh = false): boolean {
  if (!forceRefresh && cachedAvailability !== null) return cachedAvailability;
  if (process.platform !== 'darwin' || !existsSync(SEATBELT_BIN)) {
    cachedAvailability = false;
    return false;
  }
  try {
    execFileSync(SEATBELT_BIN, ['-p', '(version 1)(allow default)', '/usr/bin/true'], {
      timeout: 1_500,
      stdio: 'ignore',
    });
    cachedAvailability = true;
  } catch {
    // Nested sandboxes (e.g. CI or outer Seatbelt wrappers) cannot apply an inner profile.
    cachedAvailability = false;
  }
  return cachedAvailability;
}

/** Resets cached availability probe and git common-dir LRU cache (for unit tests). */
export function resetSeatbeltAvailabilityCache(): void {
  cachedAvailability = null;
  gitCommonDirCache.clear();
}

/**
 * Resolves the final spawn executable + args, wrapping in macOS Seatbelt when enabled and supported.
 */
export function resolveSandboxCommand(params: {
  executable: string;
  args: readonly string[];
  cwd: string;
  permissionMode?: CliPermissionMode;
  agent?: CliAgentId;
  sandbox?: boolean;
  denyNetwork?: boolean;
  env?: Record<string, string>;
}): SandboxCommandSpec {
  const mode = params.permissionMode ?? 'workspace-write';
  if (params.sandbox === false || mode === 'full-access' || !isSeatbeltAvailable()) {
    return {
      executable: params.executable,
      args: [...params.args],
      sandboxed: false,
    };
  }

  const extraWritablePaths: string[] = [];
  const socketPath = params.env?.BRAIN_ORCH_SOCKET;
  if (socketPath) extraWritablePaths.push(dirname(socketPath));
  const scratchDir = params.env?.BRAIN_CHAT_SCRATCH_DIR;
  if (scratchDir) extraWritablePaths.push(scratchDir);

  const profile = buildSeatbeltProfile({
    cwd: params.cwd,
    permissionMode: mode,
    ...(params.agent !== undefined ? { agent: params.agent } : {}),
    extraWritablePaths,
    ...(params.denyNetwork !== undefined ? { denyNetwork: params.denyNetwork } : {}),
  });

  if (!profile) {
    return {
      executable: params.executable,
      args: [...params.args],
      sandboxed: false,
    };
  }

  return {
    executable: SEATBELT_BIN,
    args: ['-p', profile, '--', params.executable, ...params.args],
    sandboxed: true,
    profile,
  };
}
