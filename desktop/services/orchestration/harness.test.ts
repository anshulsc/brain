import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  captureGitCheckpoint,
  deleteRunCheckpointRefs,
  diffCheckpoint,
  restoreGitCheckpoint,
} from './checkpoints.js';
import { OrchestrationCoordinator } from './coordinator.js';
import { OrchestrationDb } from './db.js';
import {
  buildVerificationRetryPrompt,
  loadWorkspaceVerifyConfig,
  runVerificationSuite,
} from './verifier.js';

function initTestGitRepo(dir: string): void {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test Author',
    GIT_AUTHOR_EMAIL: 'test@brain.local',
    GIT_COMMITTER_NAME: 'Test Author',
    GIT_COMMITTER_EMAIL: 'test@brain.local',
  };
  execFileSync('git', ['-C', dir, 'init', '-q'], { env: gitEnv });
  writeFileSync(join(dir, '.gitignore'), '.env\n', 'utf8');
  writeFileSync(join(dir, 'app.ts'), 'export const value = 1;\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '.gitignore', 'app.ts'], { env: gitEnv });
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'initial commit'], { env: gitEnv });
}

describe('Git Checkpoints & Safe Restore', () => {
  it('diffs checkpoint snapshots across two turns and the live tree without touching the real index', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'brain-ckpt-diff-'));
    try {
      initTestGitRepo(repo);
      const first = await captureGitCheckpoint({
        cwd: repo,
        runId: 'run_diff',
        checkpointId: 'before_turn_1',
        label: 'Before turn 1',
      });
      expect(first).not.toBeNull();
      if (!first) return;

      writeFileSync(join(repo, 'app.ts'), 'export const value = 2;\n', 'utf8');
      writeFileSync(join(repo, 'turn-one.ts'), 'export const turn = 1;\n', 'utf8');
      const second = await captureGitCheckpoint({
        cwd: repo,
        runId: 'run_diff',
        checkpointId: 'before_turn_2',
        label: 'Before turn 2',
      });
      expect(second).not.toBeNull();
      if (!second) return;

      writeFileSync(join(repo, 'app.ts'), 'export const value = 3;\n', 'utf8');
      rmSync(join(repo, 'turn-one.ts'));
      writeFileSync(join(repo, 'turn-two.ts'), 'export const turn = 2;\n', 'utf8');

      const betweenTurns = await diffCheckpoint(repo, second.commitSha, first.commitSha);
      expect(betweenTurns).toMatchObject({
        fromSha: first.commitSha,
        toSha: second.commitSha,
        filesChanged: 2,
        insertions: 2,
        deletions: 1,
        truncated: false,
      });
      expect(betweenTurns.diff).toContain('-export const value = 1;');
      expect(betweenTurns.diff).toContain('+export const value = 2;');
      expect(betweenTurns.diff).toContain('turn-one.ts');

      const sinceSecondTurn = await diffCheckpoint(repo, second.commitSha);
      expect(sinceSecondTurn).toMatchObject({
        fromSha: second.commitSha,
        toSha: null,
        filesChanged: 3,
        insertions: 2,
        deletions: 2,
        truncated: false,
      });
      expect(sinceSecondTurn.diff).toContain('+export const value = 3;');
      expect(sinceSecondTurn.diff).toContain('-export const turn = 1;');
      expect(sinceSecondTurn.diff).toContain('+export const turn = 2;');
      expect(sinceSecondTurn.diff).not.toContain('SECRET');
      expect(execFileSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], {
        encoding: 'utf8',
      })).toBe('');
      await expect(diffCheckpoint(repo, '../../etc/passwd')).rejects.toThrow('Invalid checkpoint');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('captures tracked edits + untracked files without touching git index and restores cleanly while preserving ignored files', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'brain-ckpt-repo-'));
    try {
      initTestGitRepo(repo);
      // Pre-turn user state: unstaged edit + untracked draft + ignored .env
      writeFileSync(join(repo, 'app.ts'), 'export const value = 2;\n', 'utf8');
      writeFileSync(join(repo, 'draft.md'), '# My draft\n', 'utf8');
      writeFileSync(join(repo, '.env'), 'SECRET=keep-me\n', 'utf8');

      const cp = await captureGitCheckpoint({
        cwd: repo,
        runId: 'run_123',
        checkpointId: 'ckpt_1',
        label: 'Before turn 1',
      });
      expect(cp).not.toBeNull();
      expect(cp?.refName).toBe('refs/brain-checkpoints/run_123/ckpt_1');

      // Real git index must still be clean (unstaged edit remains unstaged).
      const staged = execFileSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], {
        encoding: 'utf8',
      }).trim();
      expect(staged).toBe('');

      // Simulate rogue agent turn mutating tracked file, deleting draft, adding nested junk file.
      writeFileSync(join(repo, 'app.ts'), 'export const value = 999;\n', 'utf8');
      rmSync(join(repo, 'draft.md'));
      mkdirSync(join(repo, 'src', 'junk'), { recursive: true });
      writeFileSync(join(repo, 'src', 'junk', 'oops.ts'), 'bad code\n', 'utf8');

      const restored = await restoreGitCheckpoint({
        cwd: repo,
        commitSha: cp?.commitSha ?? '',
      });
      expect(restored.removedUntracked).toBe(1);
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('export const value = 2;\n');
      expect(readFileSync(join(repo, 'draft.md'), 'utf8')).toBe('# My draft\n');
      expect(existsSync(join(repo, 'src', 'junk', 'oops.ts'))).toBe(false);
      expect(readFileSync(join(repo, '.env'), 'utf8')).toBe('SECRET=keep-me\n');

      await deleteRunCheckpointRefs(repo, 'run_123');
      const remainingRefs = execFileSync('git', ['-C', repo, 'for-each-ref', 'refs/brain-checkpoints/run_123/'], {
        encoding: 'utf8',
      }).trim();
      expect(remainingRefs).toBe('');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('Deterministic Verification Loops + Coordinator Checkpoints', () => {
  it('auto-captures checkpoints, retries on verification failure, passes on self-heal, and supports reversible checkpoint restore', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-harness-e2e-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(repo, { recursive: true });
    initTestGitRepo(repo);

    // Add `.brain/verify.json` requiring `status.txt` to contain "OK".
    mkdirSync(join(repo, '.brain'), { recursive: true });
    writeFileSync(
      join(repo, '.brain', 'verify.json'),
      JSON.stringify({
        maxRetries: 2,
        onlyWhenDirty: true,
        commands: [
          {
            name: 'check-status',
            command: 'grep -q "^OK$" status.txt',
          },
        ],
      }),
      'utf8',
    );
    const loaded = loadWorkspaceVerifyConfig(repo);
    expect(loaded?.commands).toHaveLength(1);
    expect(loaded?.maxRetries).toBe(2);

    let workerCalls = 0;
    const seenPrompts: string[] = [];
    const seenSessionIds: Array<string | undefined> = [];
    const events: string[] = [];

    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      onEvent: (event) => { events.push(event.kind); },
      runWorker: (request) => {
        workerCalls += 1;
        seenPrompts.push(request.prompt);
        seenSessionIds.push(request.sessionId);
        if (workerCalls === 1) {
          // Turn 1 writes failing content — verification should catch it and auto-retry.
          writeFileSync(join(request.cwd, 'status.txt'), 'BROKEN\n', 'utf8');
          return Promise.resolve({
            text: 'Wrote status.txt (first attempt).',
            sessionId: 'sess_verify_1',
            exitCode: 0,
            stderr: '',
          });
        }
        // Retry attempt fixes the file so verification passes.
        writeFileSync(join(request.cwd, 'status.txt'), 'OK\n', 'utf8');
        return Promise.resolve({
          text: 'Fixed status.txt to OK.',
          sessionId: 'sess_verify_1',
          exitCode: 0,
          stderr: '',
        });
      },
    });

    try {
      const created = await coordinator.createRun({
        objective: 'Create valid status file',
        repoPath: repo,
        tasks: [
          {
            id: 't1',
            title: 'Write status',
            spec: 'Create status.txt containing OK',
            agentId: 'claude',
            worktreeMode: 'current',
          },
        ],
      });

      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 30));
      }

      const done = coordinator.getRun(created.run.id);
      expect(done?.run.status).toBe('completed');
      expect(workerCalls).toBe(2);
      expect(seenSessionIds).toEqual([undefined, 'sess_verify_1']);
      expect(seenPrompts[1]).toContain('Deterministic verification failed');
      expect(seenPrompts[1]).toContain('check-status');

      const disp = done?.dispatches[0];
      expect(disp?.verification?.status).toBe('passed');
      expect(disp?.verification?.attempt).toBe(2);
      expect(done?.messages.some((m) => m.kind === 'verification')).toBe(true);
      expect(done?.tasks[0]?.evidence).toContain('[PASS] check-status');

      // Checkpoint from before Turn 0 exists and restoring it removes `status.txt` + creates a backup checkpoint.
      expect(done?.checkpoints).toHaveLength(1);
      const cp0 = done?.checkpoints[0];
      expect(cp0?.turnIndex).toBe(0);
      expect(existsSync(join(repo, 'status.txt'))).toBe(true);

      const restoreRes = await coordinator.restoreCheckpoint(cp0?.id ?? '');
      expect(existsSync(join(repo, 'status.txt'))).toBe(false);
      expect(restoreRes.backupCheckpoint).not.toBeNull();
      expect(restoreRes.checkpoint.restoredAt).not.toBeNull();
      expect(events).toContain('workspace-changed');

      // Undo the restore via the automatic pre-restore backup checkpoint!
      await coordinator.restoreCheckpoint(restoreRes.backupCheckpoint?.id ?? '');
      expect(readFileSync(join(repo, 'status.txt'), 'utf8')).toBe('OK\n');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('settles task as failed when verification retries are exhausted', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-verify-exhaust-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(repo, { recursive: true });
    let calls = 0;

    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: () => {
        calls += 1;
        return Promise.resolve({ text: `Attempt ${String(calls)}`, sessionId: 'sess_x', exitCode: 0, stderr: '' });
      },
    });

    try {
      const created = await coordinator.createRun({
        objective: 'Exhaust retries',
        repoPath: repo,
        tasks: [
          {
            id: 't_fail',
            title: 'Always fail check',
            spec: 'Do work',
            agentId: 'kimi',
            verifyCommands: ['echo "boom" >&2 && exit 2'],
            maxVerifyRetries: 1,
          },
        ],
      });

      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 30));
      }

      const final = coordinator.getRun(created.run.id);
      expect(calls).toBe(2); // 1 initial + 1 retry
      expect(final?.run.status).toBe('failed');
      expect(final?.tasks[0]?.outcome).toBe('failed');
      expect(final?.dispatches[0]?.verification?.status).toBe('failed');
      expect(final?.tasks[0]?.evidence).toContain('boom');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('runs verification suite sequentially and formats retry prompt cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-verify-suite-'));
    try {
      const suite = await runVerificationSuite({
        cwd: dir,
        commands: [
          { name: 'ok-step', command: 'echo fine', timeoutMs: 10_000 },
          { name: 'bad-step', command: 'echo "type error at foo.ts:9" && exit 1', timeoutMs: 10_000 },
          { name: 'skipped-step', command: 'echo should-not-run', timeoutMs: 10_000 },
        ],
      });
      expect(suite.passed).toBe(false);
      expect(suite.checks).toHaveLength(2);
      const prompt = buildVerificationRetryPrompt({ attempt: 1, maxRetries: 2, checks: suite.checks });
      expect(prompt).toContain('bad-step');
      expect(prompt).toContain('type error at foo.ts:9');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrates legacy orchestration SQLite databases cleanly to support checkpoints and verification messages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-db-migrate-'));
    const dbPath = join(dir, 'legacy.sqlite');
    try {
      // Seed an older v0.6.0 schema lacking `checkpoints`, `verification_json`, and `'verification'` kind.
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE runs (id TEXT PRIMARY KEY, objective TEXT NOT NULL, repo_path TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE tasks (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL, deps_json TEXT NOT NULL DEFAULT '[]', agent_id TEXT NOT NULL, model TEXT, worktree_mode TEXT NOT NULL DEFAULT 'none', status TEXT NOT NULL, outcome TEXT, summary TEXT, evidence TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE dispatches (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT NOT NULL, agent_id TEXT NOT NULL, token_hash TEXT NOT NULL, pid INTEGER, session_id TEXT, worktree_path TEXT, branch_name TEXT, status TEXT NOT NULL, last_output_tail TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE messages (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, dispatch_id TEXT, from_handle TEXT NOT NULL, to_handle TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('worker_done','question','answer','steer','decision_gate','escalation')), subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
        CREATE TABLE decision_gates (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, task_id TEXT NOT NULL, dispatch_id TEXT NOT NULL, question TEXT NOT NULL, options_json TEXT NOT NULL, status TEXT NOT NULL, decision TEXT, created_at INTEGER NOT NULL, decided_at INTEGER);
        INSERT INTO runs VALUES ('run_old', 'Old run', NULL, 'active', 1, 1);
        INSERT INTO messages VALUES ('msg_old', 'run_old', NULL, 'coordinator', 'd1', 'steer', 'Hi', 'Body', 0, 1);
      `);
      legacy.close();

      const upgraded = new OrchestrationDb(dbPath);
      try {
        const msg = upgraded.recordMessage({
          runId: 'run_old',
          dispatchId: null,
          fromHandle: 'verifier',
          toHandle: 'd1',
          kind: 'verification',
          subject: 'Check failed',
          body: 'Exit 1',
        });
        expect(msg.kind).toBe('verification');
        const detail = upgraded.getRunDetail('run_old');
        expect(detail?.messages).toHaveLength(2);
        expect(detail?.checkpoints).toEqual([]);
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
