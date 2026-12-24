import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { array, number, object, string } from 'zod';
import { buildCliRuntimePath, killProcessTree } from '../ai/cli/process.js';

const DEFAULT_SETUP_TIMEOUT_MS = 180_000;

export interface WorkspaceRecipe {
  source: string;
  setup: string[];
  copyFiles: string[];
  symlinkPaths: string[];
  verify: string[];
  setupTimeoutMs: number;
}

export interface WorkspaceRecipeResult {
  source: string;
  symlinked: string[];
  copied: string[];
  setupRan: string[];
  errors: string[];
}

const recipeSchema = object({
  setup: array(string().trim().min(1).max(600)).max(12).optional(),
  copyFiles: array(string().trim().min(1).max(260)).max(24).optional(),
  symlinkPaths: array(string().trim().min(1).max(260)).max(24).optional(),
  verify: array(string().trim().min(1).max(500)).max(10).optional(),
  setupTimeoutMs: number().int().min(5_000).max(600_000).optional(),
});

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Zero-dependency parser for the declarative `brain.yaml` subset:
 * supports `setup`, `copyFiles`, `symlinkPaths`, `verify` as YAML lists, inline `[a, b]` arrays,
 * or multiline `|` scripts, plus numeric `setupTimeoutMs`.
 */
export function parseBrainYaml(raw: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let activeKey: string | null = null;
  let blockScalarLines: string[] | null = null;
  let blockIndent = 0;

  const flushBlockScalar = (): void => {
    if (!activeKey || !blockScalarLines) return;
    const cmds = blockScalarLines
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    if (cmds.length > 0) out[activeKey] = cmds;
    blockScalarLines = null;
    blockIndent = 0;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const indent = rawLine.length - rawLine.trimStart().length;

    if (blockScalarLines !== null) {
      if (trimmed === '' || indent >= blockIndent) {
        if (blockIndent === 0 && trimmed !== '') blockIndent = indent;
        blockScalarLines.push(rawLine.slice(blockIndent));
        continue;
      }
      flushBlockScalar();
    }

    if (!trimmed || trimmed.startsWith('#')) continue;

    // Top-level key: value
    if (indent === 0) {
      const colonIdx = rawLine.indexOf(':');
      if (colonIdx <= 0) continue;
      const key = rawLine.slice(0, colonIdx).trim();
      const rest = rawLine.slice(colonIdx + 1).trim();
      activeKey = key;

      if (rest === '|' || rest === '>') {
        blockScalarLines = [];
        blockIndent = 0;
        continue;
      }
      if (!rest) {
        out[key] = [];
        continue;
      }
      if (rest.startsWith('[') && rest.endsWith(']')) {
        const inner = rest.slice(1, -1).trim();
        out[key] = inner
          ? inner.split(',').map((item) => unquoteYamlScalar(item)).filter(Boolean)
          : [];
        continue;
      }
      if (/^\d+$/.test(rest)) {
        out[key] = Number(rest);
      } else {
        out[key] = [unquoteYamlScalar(rest)];
      }
      continue;
    }

    // Indented list item (`- value`)
    if (activeKey && trimmed.startsWith('- ')) {
      const value = unquoteYamlScalar(trimmed.slice(2));
      if (!value) continue;
      const existing = Array.isArray(out[activeKey]) ? (out[activeKey] as string[]) : [];
      existing.push(value);
      out[activeKey] = existing;
    }
  }
  flushBlockScalar();
  return out;
}

/** Loads an optional per-workspace recipe from `brain.yaml`, `brain.yml`, or `.brain/workspace.json`. */
export function loadWorkspaceRecipe(repoRoot: string): WorkspaceRecipe | null {
  const root = resolve(repoRoot);
  const candidates: Array<{ path: string; kind: 'yaml' | 'json' }> = [
    { path: join(root, 'brain.yaml'), kind: 'yaml' },
    { path: join(root, 'brain.yml'), kind: 'yaml' },
    { path: join(root, '.brain', 'workspace.json'), kind: 'json' },
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate.path)) continue;
    try {
      const raw = readFileSync(candidate.path, 'utf8');
      const data: unknown =
        candidate.kind === 'json' ? JSON.parse(raw) : parseBrainYaml(raw);
      const parsed = recipeSchema.safeParse(data);
      if (!parsed.success) continue;
      return {
        source: candidate.path,
        setup: parsed.data.setup ?? [],
        copyFiles: parsed.data.copyFiles ?? [],
        symlinkPaths: parsed.data.symlinkPaths ?? [],
        verify: parsed.data.verify ?? [],
        setupTimeoutMs: parsed.data.setupTimeoutMs ?? DEFAULT_SETUP_TIMEOUT_MS,
      };
    } catch {
      continue;
    }
  }
  return null;
}

function resolveSafeRelative(baseDir: string, relPath: string): string | null {
  const cleaned = relPath.trim();
  if (!cleaned || isAbsolute(cleaned) || cleaned.includes('\0')) return null;
  const root = resolve(baseDir);
  const full = resolve(root, cleaned);
  if (full === root || !full.startsWith(`${root}${sep}`)) return null;
  return full;
}

function runSetupCommand(cwd: string, command: string, timeoutMs: number, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(`Setup command "${command}" was cancelled.`);
  return new Promise((resolveRun) => {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: resolve(cwd),
      env: { ...process.env, PATH: buildCliRuntimePath('/bin/sh', process.env.PATH) },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const killChild = killProcessTree(child);
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);
    const onAbort = (): void => {
      killChild();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const append = (chunk: string): void => { output = `${output}${chunk}`.slice(-2_000); };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const finish = (err: string | null): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolveRun(err);
    };
    child.once('error', (error) => { finish(error.message); });
    child.once('close', (code) => {
      if (signal?.aborted) finish(`Setup command "${command}" was cancelled.`);
      else if (timedOut) finish(`Setup command "${command}" timed out.`);
      else if (code !== 0) finish(`Setup command "${command}" failed (exit ${String(code ?? 1)}): ${output.trim()}`);
      else finish(null);
    });
  });
}

/**
 * Applies `brain.yaml` / `.brain/workspace.json` inside a newly created worktree:
 * symlinks heavy shared dirs (e.g. `node_modules`), copies local config files (e.g. `.env.local`),
 * and executes declared setup commands.
 */
export async function applyWorkspaceRecipe(params: {
  repoRoot: string;
  worktreePath: string;
  signal?: AbortSignal;
}): Promise<WorkspaceRecipeResult | null> {
  const recipe = loadWorkspaceRecipe(params.repoRoot);
  if (!recipe) return null;

  const realRepo = realpathSync(resolve(params.repoRoot));
  const realWt = realpathSync(resolve(params.worktreePath));
  const symlinked: string[] = [];
  const copied: string[] = [];
  const setupRan: string[] = [];
  const errors: string[] = [];

  for (const rel of recipe.symlinkPaths) {
    const src = resolveSafeRelative(realRepo, rel);
    const dst = resolveSafeRelative(realWt, rel);
    if (!src || !dst) {
      errors.push(`Rejected unsafe symlink path: ${rel}`);
      continue;
    }
    if (!existsSync(src)) continue;
    try {
      if (existsSync(dst)) continue;
      const realSrc = realpathSync(src);
      if (realSrc !== realRepo && !realSrc.startsWith(`${realRepo}${sep}`)) {
        errors.push(`Symlink source escapes repository: ${rel}`);
        continue;
      }
      mkdirSync(dirname(dst), { recursive: true });
      const kind = lstatSync(realSrc).isDirectory() ? 'dir' : 'file';
      symlinkSync(realSrc, dst, kind);
      symlinked.push(rel);
    } catch (err) {
      errors.push(`Symlink failed for ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const rel of recipe.copyFiles) {
    const src = resolveSafeRelative(realRepo, rel);
    const dst = resolveSafeRelative(realWt, rel);
    if (!src || !dst) {
      errors.push(`Rejected unsafe copy path: ${rel}`);
      continue;
    }
    if (!existsSync(src)) continue;
    try {
      const realSrc = realpathSync(src);
      if (realSrc !== realRepo && !realSrc.startsWith(`${realRepo}${sep}`)) {
        errors.push(`Copy source escapes repository: ${rel}`);
        continue;
      }
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(realSrc, dst, { recursive: true, force: false });
      copied.push(rel);
    } catch (err) {
      errors.push(`Copy failed for ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const command of recipe.setup) {
    const err = await runSetupCommand(realWt, command, recipe.setupTimeoutMs, params.signal);
    if (err) {
      errors.push(err);
      break;
    }
    setupRan.push(command);
  }

  return {
    source: recipe.source,
    symlinked,
    copied,
    setupRan,
    errors,
  };
}
