import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OrchestrationCoordinator } from './coordinator.js';

function initRepo(dir: string): void {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@brain.local',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@brain.local',
  };
  execFileSync('git', ['-C', dir, 'init', '-q'], { env });
  writeFileSync(join(dir, '.gitignore'), '.env\n', 'utf8');
  writeFileSync(join(dir, 'index.ts'), 'export const version = 1;\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', '.gitignore', 'index.ts'], { env });
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init'], { env });
}

describe('Wave 3: Session Forking & Best-of-N Race Winner Adoption', () => {
  it('forks a session into an isolated sibling worktree preserving uncommitted edits', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-fork-e2e-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(repo, { recursive: true });
    initRepo(repo);

    const seenCwds: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenCwds.push(request.cwd);
        if (seenCwds.length === 1) {
          writeFileSync(join(request.cwd, 'index.ts'), 'export const version = 2;\n', 'utf8');
          writeFileSync(join(request.cwd, 'wip.txt'), 'parent wip\n', 'utf8');
        }
        return Promise.resolve({ text: 'Done.', sessionId: 's1', exitCode: 0, stderr: '' });
      },
    });

    try {
      const parent = await coordinator.createRun({
        objective: 'Explore approach A',
        repoPath: repo,
        tasks: [{ id: 'p1', title: 'Draft', spec: 'Draft v2', agentId: 'claude', worktreeMode: 'current' }],
      });
      const d1 = Date.now() + 6_000;
      while (Date.now() < d1 && coordinator.getRun(parent.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }
      const parentDisp = coordinator.getRun(parent.run.id)?.dispatches[0];
      expect(parentDisp).toBeDefined();

      const forked = await coordinator.forkDispatch({
        dispatchId: parentDisp?.id ?? '',
        newWorktree: true,
        targetAgentId: 'kimi',
        note: 'Try alternative approach B',
      });
      const d2 = Date.now() + 6_000;
      while (Date.now() < d2 && coordinator.getRun(forked.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(forked.run.objective).toContain('[Fork]');
      expect(seenCwds).toHaveLength(2);
      const forkCwd = seenCwds[1] ?? '';
      expect(resolve(forkCwd)).not.toBe(resolve(repo));
      expect(readFileSync(join(forkCwd, 'index.ts'), 'utf8')).toBe('export const version = 2;\n');
      expect(readFileSync(join(forkCwd, 'wip.txt'), 'utf8')).toBe('parent wip\n');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('runs a Best-of-2 race in isolated worktrees and adopts the winner safely with reversible backup', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-race-e2e-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(repo, { recursive: true });
    initRepo(repo);
    writeFileSync(join(repo, '.env'), 'KEEP_SECRET=1\n', 'utf8');

    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        if (request.agent === 'claude') {
          writeFileSync(join(request.cwd, 'index.ts'), 'export const version = 100;\n', 'utf8');
          writeFileSync(join(request.cwd, 'winner.ts'), 'export const won = "claude";\n', 'utf8');
        } else {
          writeFileSync(join(request.cwd, 'index.ts'), 'export const version = 50;\n', 'utf8');
        }
        return Promise.resolve({
          text: `${request.agent} finished`,
          sessionId: `s_${request.agent}`,
          exitCode: 0,
          stderr: '',
        });
      },
    });

    try {
      const race = await coordinator.createRun({
        objective: 'Race implementation',
        repoPath: repo,
        tasks: [
          { id: 'c1', title: 'Claude candidate', spec: 'Solve task', agentId: 'claude', worktreeMode: 'new-branch' },
          { id: 'c2', title: 'Kimi candidate', spec: 'Solve task', agentId: 'kimi', worktreeMode: 'new-branch' },
        ],
      });
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && coordinator.getRun(race.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 30));
      }

      const done = coordinator.getRun(race.run.id);
      expect(done?.run.status).toBe('completed');
      const claudeDisp = done?.dispatches.find((d) => d.agentId === 'claude');
      expect(claudeDisp?.worktreePath).toBeTruthy();

      // Main repo is still untouched before adoption.
      expect(readFileSync(join(repo, 'index.ts'), 'utf8')).toBe('export const version = 1;\n');

      // Adopt Claude's winning worktree!
      const adopted = await coordinator.adoptWorktreeBranch(claudeDisp?.id ?? '');
      expect(adopted.backupCheckpoint).not.toBeNull();
      expect(readFileSync(join(repo, 'index.ts'), 'utf8')).toBe('export const version = 100;\n');
      expect(readFileSync(join(repo, 'winner.ts'), 'utf8')).toBe('export const won = "claude";\n');
      expect(readFileSync(join(repo, '.env'), 'utf8')).toBe('KEEP_SECRET=1\n');

      // Undo adoption cleanly via pre-adopt safety backup checkpoint!
      await coordinator.restoreCheckpoint(adopted.backupCheckpoint?.id ?? '');
      expect(readFileSync(join(repo, 'index.ts'), 'utf8')).toBe('export const version = 1;\n');
      expect(existsSync(join(repo, 'winner.ts'))).toBe(false);
      expect(readFileSync(join(repo, '.env'), 'utf8')).toBe('KEEP_SECRET=1\n');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
