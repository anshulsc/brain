import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OrchestrationCoordinator } from './coordinator.js';
import { parseLsofCwds, parseLsofListeners } from './ports.js';
import { applyWorkspaceRecipe, parseBrainYaml } from './recipes.js';
import { estimateContextLimitTokens } from './telemetry.js';

function initGitRepo(dir: string): void {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@brain.local',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@brain.local',
  };
  execFileSync('git', ['-C', dir, 'init', '-q'], { env });
  writeFileSync(join(dir, 'README.md'), '# Repo\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', 'README.md'], { env });
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init'], { env });
}

describe('Wave 2: Lifecycle Hooks, Workspace Recipes, Ports, Telemetry & Handoff', () => {
  it('parses brain.yaml lists, inline arrays, block scripts, and applies symlink/copy/setup safely', async () => {
    const parsed = parseBrainYaml(`
# Workspace recipe
symlinkPaths:
  - node_modules
copyFiles: [.env.local, "../escape.txt"]
setupTimeoutMs: 45000
setup: |
  echo "bootstrapped" > .setup-ran
verify:
  - npm run typecheck
`);
    expect(parsed.symlinkPaths).toEqual(['node_modules']);
    expect(parsed.copyFiles).toEqual(['.env.local', '../escape.txt']);
    expect(parsed.setupTimeoutMs).toBe(45000);
    expect(parsed.setup).toEqual(['echo "bootstrapped" > .setup-ran']);
    expect(parsed.verify).toEqual(['npm run typecheck']);

    const tempDir = mkdtempSync(join(tmpdir(), 'brain-recipe-'));
    const repo = join(tempDir, 'repo');
    const wt = join(tempDir, 'wt');
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');
    writeFileSync(join(repo, '.env.local'), 'PORT=5173\n', 'utf8');
    writeFileSync(
      join(repo, 'brain.yaml'),
      [
        'symlinkPaths:',
        '  - node_modules',
        'copyFiles:',
        '  - .env.local',
        '  - ../secret',
        'setup:',
        '  - echo "ready" > setup.ok',
      ].join('\n'),
      'utf8',
    );
    try {
      const res = await applyWorkspaceRecipe({ repoRoot: repo, worktreePath: wt });
      expect(res).not.toBeNull();
      expect(res?.symlinked).toEqual(['node_modules']);
      expect(res?.copied).toEqual(['.env.local']);
      expect(res?.setupRan).toEqual(['echo "ready" > setup.ok']);
      expect(res?.errors.some((e) => e.includes('unsafe copy path'))).toBe(true);
      expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(wt, '.env.local'), 'utf8')).toBe('PORT=5173\n');
      expect(readFileSync(join(wt, 'setup.ok'), 'utf8').trim()).toBe('ready');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('executes PreDispatch context injection, PreComplete guardrails, telemetry accumulation, and cross-agent handoff', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-hooks-e2e-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(join(repo, '.brain'), { recursive: true });
    initGitRepo(repo);
    writeFileSync(join(repo, 'AGENTS.md'), '# Rules\n', 'utf8');
    writeFileSync(
      join(repo, '.brain', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreDispatch: [
            { name: 'env-note', command: 'echo "Branch policy: strict"', injectOutput: true },
          ],
          PostTurn: [
            { name: 'post-audit', command: 'echo "post ok"', onBlock: 'warn' },
          ],
        },
      }),
      'utf8',
    );

    const seenPrompts: string[] = [];
    const seenScratchDirs: Array<string | undefined> = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      visualsRoot: join(tempDir, 'visuals'),
      runWorker: (request) => {
        seenPrompts.push(request.prompt);
        seenScratchDirs.push(request.env?.BRAIN_CHAT_SCRATCH_DIR);
        return Promise.resolve({
          text: `Completed by ${request.agent}.`,
          sessionId: `sess_${request.agent}`,
          usage: { inputTokens: 12_000, outputTokens: 1_500, cachedTokens: 4_000 },
          exitCode: 0,
          stderr: '',
        });
      },
    });

    try {
      const created = await coordinator.createRun({
        objective: 'Build telemetry',
        repoPath: repo,
        tasks: [
          {
            id: 't1',
            title: 'Implement feature',
            spec: 'Wire telemetry and hooks',
            agentId: 'claude',
            model: 'claude-opus-5-5',
            worktreeMode: 'current',
          },
        ],
      });

      const deadline = Date.now() + 6_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 30));
      }

      const done = coordinator.getRun(created.run.id);
      expect(done?.run.status).toBe('completed');
      expect(seenPrompts[0]).toContain('[Hook env-note]');
      expect(seenPrompts[0]).toContain('Branch policy: strict');
      expect(seenScratchDirs[0]).toBeTruthy();
      expect(existsSync(seenScratchDirs[0] ?? '')).toBe(true);

      const disp = done?.dispatches[0];
      expect(disp?.telemetry?.inputTokens).toBe(12_000);
      expect(disp?.telemetry?.outputTokens).toBe(1_500);
      expect(disp?.telemetry?.cachedTokens).toBe(4_000);
      expect(disp?.telemetry?.contextLimitTokens).toBe(200_000);
      expect(disp?.telemetry?.instructionFiles).toContain('AGENTS.md');
      expect(disp?.telemetry?.instructionFiles).toContain('.brain/hooks.json');
      expect(disp?.telemetry?.hooks.map((h) => h.name)).toEqual(['env-note', 'post-audit']);

      // Cross-agent compacted handoff from Claude -> Kimi!
      const handed = await coordinator.handoffDispatch({
        dispatchId: disp?.id ?? '',
        targetAgentId: 'kimi',
        note: 'Now add unit tests.',
      });
      const handoffDeadline = Date.now() + 6_000;
      while (Date.now() < handoffDeadline && coordinator.getRun(handed.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 30));
      }
      const handoffDone = coordinator.getRun(handed.run.id);
      expect(handoffDone?.run.status).toBe('completed');
      expect(handoffDone?.run.objective).toContain('[Handoff → kimi]');
      expect(handoffDone?.tasks[0]?.agentId).toBe('kimi');
      expect(seenPrompts[1]).toContain('# Compacted Session Handoff');
      expect(seenPrompts[1]).toContain('Now add unit tests.');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('opens a Brain decision gate when a PreDispatch hook blocks with onBlock=gate', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-hook-gate-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(join(repo, '.brain'), { recursive: true });
    writeFileSync(
      join(repo, '.brain', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreDispatch: [
            { name: 'protect-prod', command: 'echo "Requires sign-off" && exit 1', onBlock: 'gate' },
          ],
        },
      }),
      'utf8',
    );
    let workerCalled = false;
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: () => {
        workerCalled = true;
        return Promise.resolve({ text: 'ok', exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Guarded action',
        repoPath: repo,
        tasks: [{ title: 'Deploy', spec: 'Run deploy', agentId: 'claude' }],
      });
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline && (coordinator.getRun(created.run.id)?.gates.length ?? 0) === 0) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const detail = coordinator.getRun(created.run.id);
      expect(workerCalled).toBe(false);
      expect(detail?.gates).toHaveLength(1);
      expect(detail?.gates[0]?.question).toContain('protect-prod');
      expect(detail?.gates[0]?.question).toContain('Requires sign-off');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('parses lsof listener & CWD output and estimates model context limits cleanly', () => {
    const listeners = parseLsofListeners([
      'p1234',
      'cnode',
      'n127.0.0.1:5173',
      'p99',
      'csystemd',
      'n*:80',
      'p5678',
      'cpython3',
      'n[::1]:8000',
    ].join('\n'));
    expect(listeners).toEqual([
      { pid: 1234, command: 'node', port: 5173, host: 'localhost' },
      { pid: 5678, command: 'python3', port: 8000, host: 'localhost' },
    ]);

    const cwds = parseLsofCwds('p1234\nn/Users/dev/brain\np5678\nn/Users/dev/api\n');
    expect(cwds.get(1234)).toBe('/Users/dev/brain');
    expect(cwds.get(5678)).toBe('/Users/dev/api');

    expect(estimateContextLimitTokens('gemini', 'gemini-3.5-pro')).toBe(1_000_000);
    expect(estimateContextLimitTokens('kimi', 'kimi-k2.5')).toBe(256_000);
    expect(estimateContextLimitTokens('codex', 'gpt-5.4')).toBe(400_000);
    expect(estimateContextLimitTokens('claude', 'claude-opus-5-5')).toBe(200_000);
  });
});
