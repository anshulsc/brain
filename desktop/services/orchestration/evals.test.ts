import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OrchRunDetail } from '../../../shared/ipc/orchestration.js';
import {
  formatEvalLeaderboardCsv,
  formatEvalLeaderboardMarkdown,
  listEvalSuites,
  loadEvalSuite,
  parseEvalSuiteJson,
  runEvalSuite,
} from './evals.js';
import {
  exportSanitizedRunTrace,
  parseSanitizedRunTrace,
  redactSensitiveText,
  serializeSanitizedRunTrace,
} from './traceExport.js';

function initGitRepo(dir: string): void {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Eval Tester',
    GIT_AUTHOR_EMAIL: 'eval@example.local',
    GIT_COMMITTER_NAME: 'Eval Tester',
    GIT_COMMITTER_EMAIL: 'eval@example.local',
  };
  execFileSync('git', ['-C', dir, 'init', '-q'], { env });
  writeFileSync(join(dir, 'value.txt'), '0\n', 'utf8');
  execFileSync('git', ['-C', dir, 'add', 'value.txt'], { env });
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init'], { env });
}

describe('evals — Zod suite validation, multi-contender benchmark & leaderboard formatting', () => {
  it('validates .brain/evals/*.json suites and rejects malformed configs', () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-eval-load-'));
    try {
      mkdirSync(join(temp, '.brain', 'evals'), { recursive: true });
      writeFileSync(
        join(temp, '.brain', 'evals', 'smoke.json'),
        JSON.stringify({
          name: 'Smoke Benchmark',
          description: 'Compare two agents',
          tasks: [
            {
              id: 'task-1',
              prompt: 'Write 42 into value.txt',
              verifyCommands: ['grep -q "^42$" value.txt'],
              maxAttempts: 2,
            },
          ],
          contenders: [
            { agentId: 'claude', model: 'claude-sonnet-4' },
            { agentId: 'kimi', model: 'kimi-k2' },
          ],
        }),
        'utf8',
      );
      writeFileSync(join(temp, '.brain', 'evals', 'broken.json'), '{not valid json', 'utf8');

      const listed = listEvalSuites(temp);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.name).toBe('Smoke Benchmark');

      const loaded = loadEvalSuite(temp, 'smoke');
      expect(loaded.tasks).toHaveLength(1);
      expect(loaded.contenders).toHaveLength(2);

      expect(() => parseEvalSuiteJson(JSON.stringify({ name: '', tasks: [], contenders: [] }))).toThrow(
        /Invalid eval suite schema/i,
      );
      expect(() => loadEvalSuite(temp, '../escape.json')).toThrow(/Invalid eval suite name/i);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('runs a mocked 2-contender eval across isolated worktrees and formats Markdown & CSV leaderboards', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'brain-eval-run-'));
    const repo = join(temp, 'repo');
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);

    try {
      const suite = parseEvalSuiteJson(
        JSON.stringify({
          name: 'Two-Contender Bench',
          tasks: [
            {
              id: 'set-value',
              title: 'Update value.txt',
              prompt: 'Set value.txt to 42',
              verifyCommands: ['grep -q "^42$" value.txt'],
              maxAttempts: 2,
            },
          ],
          contenders: [
            { id: 'kimi-fast', label: 'Kimi K2', agentId: 'kimi', model: 'kimi-k2' },
            { id: 'claude-pro', label: 'Claude Sonnet', agentId: 'claude', model: 'claude-sonnet-4' },
          ],
        }),
      );

      let kimiCalls = 0;
      const report = await runEvalSuite({
        workspacePath: repo,
        worktreesRoot: join(temp, 'worktrees'),
        suite,
        runWorker: (req) => {
          if (req.agent === 'kimi') {
            kimiCalls += 1;
            // First attempt fails verification; second attempt self-heals
            writeFileSync(join(req.cwd, 'value.txt'), kimiCalls === 1 ? 'wrong\n' : '42\n', 'utf8');
            return Promise.resolve({
              text: kimiCalls === 1 ? 'try 1' : 'fixed to 42',
              sessionId: 'kimi-sess-1',
              usage: { inputTokens: 1_000, outputTokens: 300, cachedTokens: 200 },
              exitCode: 0,
              stderr: '',
            });
          }
          // Claude fails both attempts
          writeFileSync(join(req.cwd, 'value.txt'), '99\n', 'utf8');
          return Promise.resolve({
            text: 'wrote 99',
            usage: { inputTokens: 2_000, outputTokens: 500, cachedTokens: 0 },
            exitCode: 0,
            stderr: '',
          });
        },
      });

      expect(report.results).toHaveLength(2);
      expect(report.leaderboard).toHaveLength(2);
      expect(report.leaderboard[0]?.contenderId).toBe('kimi-fast');
      expect(report.leaderboard[0]?.passRate).toBe(1);
      expect(report.leaderboard[0]?.avgAttempts).toBe(2);
      expect(report.leaderboard[0]?.totalDiffLines).toBeGreaterThan(0);
      expect(report.leaderboard[1]?.contenderId).toBe('claude-pro');
      expect(report.leaderboard[1]?.passRate).toBe(0);

      // Ensure eval branches & worktrees were cleaned up
      const branches = execFileSync('git', ['-C', repo, 'branch'], { encoding: 'utf8' });
      expect(branches).not.toContain('brain-orch/');

      const md = formatEvalLeaderboardMarkdown(report);
      expect(md).toContain('# Eval Leaderboard — Two-Contender Bench');
      expect(md).toContain('| #1 | Kimi K2 |');
      expect(md).toContain('PASS (2)');
      expect(md).toContain('FAIL (2)');

      const csv = formatEvalLeaderboardCsv(report);
      const csvLines = csv.trim().split('\n');
      expect(csvLines).toHaveLength(3);
      expect(csvLines[0]).toContain('rank,contender_id,label');
      expect(csvLines[1]).toContain('1,kimi-fast,Kimi K2,kimi');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe('traceExport — secret & homedir redaction for .brain-trace.json', () => {
  it('redacts API keys, tokens, JWTs, credentials, and replaces homedir with ~', () => {
    const fakeHome = '/Users/exampleuser';
    const raw = [
      `Path: ${fakeHome}/Projects/app/src/index.ts`,
      'ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnop123456',
      'OPENAI_KEY=sk-proj-1234567890abcdefghijklmnop',
      'GH=ghp_1234567890abcdefghijklmnopqrstuv',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature1234567890',
      'Remote: https://alice:supersecret99@git.example.com/org/repo.git',
    ].join('\n');

    const cleaned = redactSensitiveText(raw, { homeDir: fakeHome });
    expect(cleaned).toContain('~/Projects/app/src/index.ts');
    expect(cleaned).not.toContain(fakeHome);
    expect(cleaned).not.toContain('sk-ant-');
    expect(cleaned).not.toContain('sk-proj-');
    expect(cleaned).not.toContain('ghp_123456');
    expect(cleaned).not.toContain('eyJhbGci');
    expect(cleaned).not.toContain('supersecret99');
  });

  it('exports and validates a sanitized .brain-trace.json roundtrip', () => {
    const fakeHome = '/Users/exampleuser';
    const detail: OrchRunDetail = {
      run: {
        id: 'run-42',
        objective: 'Fix auth token handling',
        repoPath: `${fakeHome}/code/demo`,
        status: 'completed',
        createdAt: 1_000,
        updatedAt: 9_000,
      },
      tasks: [
        {
          id: 't1',
          runId: 'run-42',
          title: 'Patch auth',
          spec: `Inspect ${fakeHome}/code/demo/.env`,
          deps: [],
          agentId: 'claude',
          model: 'claude-sonnet-4',
          effort: 'medium',
          mode: 'code',
          permissionMode: 'workspace-write',
          worktreeMode: 'new-branch',
          status: 'completed',
          outcome: 'succeeded',
          summary: 'Removed leaked key sk-ant-secretvalue1234567890',
          evidence: 'npm test passed',
          createdAt: 1_000,
          updatedAt: 8_500,
        },
      ],
      dispatches: [
        {
          id: 'd1',
          taskId: 't1',
          runId: 'run-42',
          agentId: 'claude',
          pid: 1234,
          sessionId: 'sess-1',
          worktreePath: `${fakeHome}/code/demo/.worktrees/t1`,
          branchName: 'brain-orch/t1',
          status: 'settled',
          lastOutputTail: 'Used header Authorization: Bearer topsecrettoken123456',
          verification: {
            status: 'passed',
            attempt: 1,
            maxAttempts: 2,
            checks: [
              {
                name: 'test',
                command: 'npm test',
                passed: true,
                exitCode: 0,
                durationMs: 1_200,
                outputTail: 'ok',
              },
            ],
            updatedAt: 8_400,
          },
          telemetry: {
            sandboxed: true,
            permissionMode: 'workspace-write',
            model: 'claude-sonnet-4',
            effort: 'medium',
            cwd: `${fakeHome}/code/demo`,
            instructionFiles: ['AGENTS.md', '.brain/rules/auth.md'],
            preamblePreview: `cwd=${fakeHome}/code/demo token=ghp_abcdefghijklmnopqrstuvwxyz1234`,
            contextLimitTokens: 200_000,
            inputTokens: 12_000,
            outputTokens: 3_500,
            cachedTokens: 4_000,
            turnsCount: 2,
            lastTurnDurationMs: 4_200,
            accountId: null,
            recipeApplied: null,
            hooks: [
              {
                event: 'PreDispatch',
                name: 'check-env',
                command: 'echo ok',
                passed: true,
                exitCode: 0,
                durationMs: 45,
                outputTail: 'ok',
                action: 'warn',
                ranAt: 1_100,
              },
            ],
            updatedAt: 8_400,
          },
          createdAt: 1_050,
          updatedAt: 8_500,
        },
      ],
      messages: [
        {
          id: 'm1',
          runId: 'run-42',
          dispatchId: 'd1',
          fromHandle: 'worker',
          toHandle: 'owner',
          kind: 'worker_done',
          subject: 'Done',
          body: 'Completed without exposing AIzaSyD1234567890abcdefghijklmnopqrstuv',
          read: true,
          createdAt: 8_500,
        },
      ],
      gates: [],
      checkpoints: [
        {
          id: 'cp1',
          runId: 'run-42',
          taskId: 't1',
          dispatchId: 'd1',
          turnIndex: 0,
          label: 'Before turn 1',
          worktreePath: `${fakeHome}/code/demo/.worktrees/t1`,
          refName: 'refs/brain-checkpoints/run-42/cp1',
          commitSha: 'abcdef1234',
          headSha: '1234567890',
          fileCount: 3,
          restoredAt: null,
          createdAt: 1_060,
        },
      ],
      queuedPrompts: [],
      convergence: 'all-done',
    };

    const trace = exportSanitizedRunTrace(detail, { homeDir: fakeHome, exportedAt: 10_000 });
    expect(trace.schemaVersion).toBe(1);
    expect(trace.redactionSummary.totalRedactions).toBeGreaterThanOrEqual(7);
    expect(trace.run.repoPath).toBe('~/code/demo');
    expect(trace.timelineStats.totalDurationMs).toBe(8_000);
    expect(trace.timelineStats.totalInputTokens).toBe(12_000);
    expect(trace.timelineStats.hookCount).toBe(1);

    const json = serializeSanitizedRunTrace(detail, { homeDir: fakeHome, exportedAt: 10_000 });
    expect(json).not.toContain(fakeHome);
    expect(json).not.toContain('sk-ant-');
    expect(json).not.toContain('topsecrettoken');
    expect(json).not.toContain('ghp_abc');
    expect(json).not.toContain('AIzaSyD');

    const roundtripped = parseSanitizedRunTrace(json);
    expect(roundtripped.run.id).toBe('run-42');
    expect(roundtripped.checkpoints).toHaveLength(1);
  });
});
