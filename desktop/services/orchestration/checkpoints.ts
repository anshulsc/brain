import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;
const GIT_AUTHOR_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Brain Checkpoint',
  GIT_AUTHOR_EMAIL: 'checkpoint@brain.local',
  GIT_COMMITTER_NAME: 'Brain Checkpoint',
  GIT_COMMITTER_EMAIL: 'checkpoint@brain.local',
};

export interface CapturedGitCheckpoint {
  worktreePath: string;
  refName: string;
  commitSha: string;
  headSha: string;
  fileCount: number;
}

export interface CheckpointDiffResult {
  repoPath: string;
  fromSha: string;
  toSha: string | null;
  diff: string;
  stat: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  truncated: boolean;
}

const MAX_CHECKPOINT_DIFF_CHARS = 120_000;
const SHA_RE = /^[0-9a-f]{7,64}$/i;

function sanitizeRefSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_').slice(0, 64);
  return cleaned || 'ckpt';
}

async function runGit(
  cwd: string,
  args: readonly string[],
  extraEnv?: Record<string, string>,
): Promise<string> {
  const { stdout } = await runFile('git', ['-C', resolve(cwd), ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4_000_000,
    ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
  });
  return stdout;
}

/**
 * Captures an immutable snapshot of the entire working tree (tracked edits, deletions,
 * AND untracked non-ignored files) into a hidden git ref `refs/brain-checkpoints/<runId>/<id>`.
 *
 * Uses a temporary `GIT_INDEX_FILE` so the user's real `.git/index` and `git stash list`
 * are never touched. Returns `null` if `cwd` is not a git repo or has no HEAD commit yet.
 */
export async function captureGitCheckpoint(params: {
  cwd: string;
  runId: string;
  checkpointId: string;
  label: string;
}): Promise<CapturedGitCheckpoint | null> {
  const root = resolve(params.cwd);
  let headSha: string;
  try {
    headSha = (await runGit(root, ['rev-parse', '--verify', 'HEAD'])).trim();
    if (!headSha) return null;
  } catch {
    return null;
  }

  const tempIndex = join(tmpdir(), `brain-ckpt-idx-${randomUUID()}`);
  const indexEnv = { ...GIT_AUTHOR_ENV, GIT_INDEX_FILE: tempIndex };
  try {
    await runGit(root, ['read-tree', headSha], indexEnv);
    await runGit(root, ['add', '-A'], indexEnv);
    const treeSha = (await runGit(root, ['write-tree'], indexEnv)).trim();
    const filesOut = await runGit(root, ['ls-files'], indexEnv);
    const fileCount = filesOut ? filesOut.split('\n').filter(Boolean).length : 0;
    const message = `brain-checkpoint: ${params.label.replace(/\s+/g, ' ').trim().slice(0, 140) || 'turn'}`;
    const commitSha = (
      await runGit(root, ['commit-tree', treeSha, '-p', headSha, '-m', message], indexEnv)
    ).trim();
    const refName = `refs/brain-checkpoints/${sanitizeRefSegment(params.runId)}/${sanitizeRefSegment(params.checkpointId)}`;
    await runGit(root, ['update-ref', refName, commitSha]);
    return {
      worktreePath: root,
      refName,
      commitSha,
      headSha,
      fileCount,
    };
  } catch {
    return null;
  } finally {
    try {
      if (existsSync(tempIndex)) rmSync(tempIndex, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function pruneEmptyParents(root: string, filePath: string): void {
  const normalizedRoot = resolve(root);
  let current = dirname(filePath);
  while (current !== normalizedRoot && current.startsWith(`${normalizedRoot}${sep}`)) {
    try {
      if (readdirSync(current).length > 0) break;
      rmSync(current, { recursive: true, force: true });
    } catch {
      break;
    }
    current = dirname(current);
  }
}

/**
 * Restores the working tree at `cwd` to the exact file state captured in `commitSha`,
 * removing post-checkpoint untracked files while preserving `.gitignore`d files (like `node_modules` / `.env`)
 * and keeping `.git/index` aligned to `HEAD`.
 */
export async function restoreGitCheckpoint(params: {
  cwd: string;
  commitSha: string;
}): Promise<{ removedUntracked: number }> {
  const root = resolve(params.cwd);
  if (!/^[0-9a-f]{7,64}$/i.test(params.commitSha)) {
    throw new Error('Invalid checkpoint commit SHA.');
  }
  await runGit(root, ['cat-file', '-e', `${params.commitSha}^{commit}`]);
  const headSha = (await runGit(root, ['rev-parse', '--verify', 'HEAD'])).trim();
  if (!headSha) throw new Error('Workspace has no HEAD commit.');

  // 1. Checkout exact snapshot tree into index & working tree (restores files, removes deleted tracked files).
  await runGit(root, ['read-tree', '--reset', '-u', params.commitSha]);

  // 2. Remove any non-ignored untracked files created after the checkpoint was captured.
  const untrackedRaw = await runGit(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  const untracked = untrackedRaw.split('\0').filter(Boolean);
  let removedUntracked = 0;
  for (const rel of untracked) {
    const full = resolve(root, rel);
    if (full !== root && full.startsWith(`${root}${sep}`)) {
      try {
        rmSync(full, { recursive: true, force: true });
        pruneEmptyParents(root, full);
        removedUntracked += 1;
      } catch {
        /* ignore */
      }
    }
  }

  // 3. Reset index back to HEAD without modifying the restored working tree.
  await runGit(root, ['reset', '--mixed', headSha]);
  return { removedUntracked };
}

/** Best-effort removal of hidden checkpoint refs created for a deleted run. */
export async function deleteRunCheckpointRefs(cwd: string, runId: string): Promise<void> {
  const root = resolve(cwd);
  const prefix = `refs/brain-checkpoints/${sanitizeRefSegment(runId)}/`;
  try {
    const out = await runGit(root, ['for-each-ref', '--format=%(refname)', prefix]);
    const refs = out.split('\n').map((line) => line.trim()).filter((line) => line.startsWith(prefix));
    for (const ref of refs) {
      try {
        await runGit(root, ['update-ref', '-d', ref]);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function parseNumStatTotals(raw: string): { filesChanged: number; insertions: number; deletions: number } {
  let filesChanged = 0;
  let insertions = 0;
  let deletions = 0;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    if (parts.length < 3) continue;
    filesChanged += 1;
    const ins = Number.parseInt(parts[0] ?? '', 10);
    const del = Number.parseInt(parts[1] ?? '', 10);
    if (Number.isFinite(ins)) insertions += ins;
    if (Number.isFinite(del)) deletions += del;
  }
  return { filesChanged, insertions, deletions };
}

/**
 * Returns a unified diff for a checkpoint:
 * - When `baseSha` is provided: diffs `baseSha` -> `commitSha` (comparing two checkpoints).
 * - When `baseSha` is omitted: diffs `commitSha` -> current working tree (including untracked
 *   non-ignored files via an ephemeral `GIT_INDEX_FILE` so `.git/index` is never mutated).
 */
export async function diffCheckpoint(
  repoPath: string,
  commitSha: string,
  baseSha?: string,
): Promise<CheckpointDiffResult> {
  const root = resolve(repoPath);
  if (!SHA_RE.test(commitSha)) {
    throw new Error('Invalid checkpoint commit SHA.');
  }
  await runGit(root, ['cat-file', '-e', `${commitSha}^{commit}`]);

  if (baseSha !== undefined) {
    if (!SHA_RE.test(baseSha)) {
      throw new Error('Invalid base checkpoint commit SHA.');
    }
    await runGit(root, ['cat-file', '-e', `${baseSha}^{commit}`]);
    const [diffRaw, statRaw, numStatRaw] = await Promise.all([
      runGit(root, ['diff', '--no-color', baseSha, commitSha]),
      runGit(root, ['diff', '--no-color', '--stat', baseSha, commitSha]),
      runGit(root, ['diff', '--no-color', '--numstat', baseSha, commitSha]),
    ]);
    const totals = parseNumStatTotals(numStatRaw);
    const truncated = diffRaw.length > MAX_CHECKPOINT_DIFF_CHARS;
    return {
      repoPath: root,
      fromSha: baseSha,
      toSha: commitSha,
      diff: truncated ? diffRaw.slice(0, MAX_CHECKPOINT_DIFF_CHARS) : diffRaw,
      stat: statRaw.trim(),
      ...totals,
      truncated,
    };
  }

  // Snapshot the live working tree (tracked + untracked non-ignored) into a temporary index
  // so diffs since a checkpoint accurately include newly added or deleted untracked files.
  const headSha = (await runGit(root, ['rev-parse', '--verify', 'HEAD'])).trim();
  const tempIndex = join(tmpdir(), `brain-ckpt-diff-${randomUUID()}`);
  const indexEnv = { ...GIT_AUTHOR_ENV, GIT_INDEX_FILE: tempIndex };
  try {
    if (headSha) {
      await runGit(root, ['read-tree', headSha], indexEnv);
    }
    await runGit(root, ['add', '-A'], indexEnv);
    const currentTreeSha = (await runGit(root, ['write-tree'], indexEnv)).trim();
    const [diffRaw, statRaw, numStatRaw] = await Promise.all([
      runGit(root, ['diff', '--no-color', commitSha, currentTreeSha]),
      runGit(root, ['diff', '--no-color', '--stat', commitSha, currentTreeSha]),
      runGit(root, ['diff', '--no-color', '--numstat', commitSha, currentTreeSha]),
    ]);
    const totals = parseNumStatTotals(numStatRaw);
    const truncated = diffRaw.length > MAX_CHECKPOINT_DIFF_CHARS;
    return {
      repoPath: root,
      fromSha: commitSha,
      toSha: null,
      diff: truncated ? diffRaw.slice(0, MAX_CHECKPOINT_DIFF_CHARS) : diffRaw,
      stat: statRaw.trim(),
      ...totals,
      truncated,
    };
  } finally {
    try {
      if (existsSync(tempIndex)) rmSync(tempIndex, { force: true });
    } catch {
      /* ignore */
    }
  }
}
