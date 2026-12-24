import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliWorkerRequest, CliWorkerResult } from '../../../shared/ipc/cli.js';
import {
  buildBugBotReviewPrompt,
  checkGhAuth,
  checkoutBranch,
  commitChanges,
  createBranch,
  createPr,
  discardFile,
  fetchFailedCheckLogs,
  getPrStatus,
  getUnresolvedPrReviewThreads,
  gitStatusDetailed,
  listBranches,
  listGitHubIssues,
  parseBugBotResponse,
  runBugBotReview,
  selectBugBotReviewer,
  stageFiles,
  stashPop,
  stashPush,
  unstageFiles,
  type CommandRunner,
} from './gitOps.js';

let repo = '';

function git(...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

function write(relPath: string, contents: string): void {
  const path = join(repo, relPath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, 'utf8');
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'brain-git-ops-'));
  execFileSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8' });
  git('config', 'user.name', 'Brain Test');
  git('config', 'user.email', 'brain-test@example.invalid');
  write('tracked.txt', 'initial\n');
  git('add', '--', 'tracked.txt');
  git('commit', '-m', 'initial');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('safe git workbench operations in a temporary repository', () => {
  it('reports, stages, unstages, commits, and discards with a recoverable backup', async () => {
    write('tracked.txt', 'changed\n');
    write('new.txt', 'new file\n');

    const initial = await gitStatusDetailed(repo);
    expect(initial.branch).toBe('main');
    expect(initial.unstaged.map((entry) => entry.path)).toEqual(['tracked.txt']);
    expect(initial.untracked.map((entry) => entry.path)).toEqual(['new.txt']);

    const staged = await stageFiles(repo, ['tracked.txt', 'new.txt']);
    expect(staged.staged.map((entry) => entry.path).sort()).toEqual(['new.txt', 'tracked.txt']);
    expect(staged.clean).toBe(false);

    const unstaged = await unstageFiles(repo, ['tracked.txt']);
    expect(unstaged.staged.map((entry) => entry.path)).toEqual(['new.txt']);
    expect(unstaged.unstaged.map((entry) => entry.path)).toEqual(['tracked.txt']);

    const discarded = await discardFile(repo, 'tracked.txt');
    expect(readFileSync(join(repo, 'tracked.txt'), 'utf8')).toBe('initial\n');
    expect(git('show', `${discarded.backupCheckpoint.commitSha}:tracked.txt`)).toBe('changed\n');

    await unstageFiles(repo, ['new.txt']);
    const untrackedDiscard = await discardFile(repo, 'new.txt');
    expect(untrackedDiscard.wasUntracked).toBe(true);
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    expect(git('show', `${untrackedDiscard.backupCheckpoint.commitSha}:new.txt`)).toBe('new file\n');
  });

  it('commits, creates and checks out branches, and round-trips stashes including untracked files', async () => {
    write('tracked.txt', 'committed change\n');
    await stageFiles(repo, ['tracked.txt']);
    const committed = await commitChanges(repo, 'feat: update tracked file\n\nVerified in a temp repo.');
    expect(committed.branch).toBe('main');
    expect(committed.commitSha).toBe(git('rev-parse', 'HEAD').trim());
    expect((await gitStatusDetailed(repo)).clean).toBe(true);

    expect(await createBranch(repo, 'feature/workbench', 'main')).toEqual({ branch: 'feature/workbench' });
    const branches = await listBranches(repo);
    expect(branches.find((branch) => branch.name === 'feature/workbench')).toMatchObject({ current: true });

    write('tracked.txt', 'stashed change\n');
    write('scratch/note.txt', 'untracked stash\n');
    const pushed = await stashPush(repo, { message: 'workbench test', includeUntracked: true });
    expect(pushed.changed).toBe(true);
    expect(readFileSync(join(repo, 'tracked.txt'), 'utf8')).toBe('committed change\n');
    expect(existsSync(join(repo, 'scratch/note.txt'))).toBe(false);

    const popped = await stashPop(repo);
    expect(popped.changed).toBe(true);
    expect(readFileSync(join(repo, 'tracked.txt'), 'utf8')).toBe('stashed change\n');
    expect(readFileSync(join(repo, 'scratch/note.txt'), 'utf8')).toBe('untracked stash\n');

    expect(await checkoutBranch(repo, 'main')).toEqual({ branch: 'main' });
    expect((await listBranches(repo)).find((branch) => branch.name === 'main')?.current).toBe(true);
  });

  it('rejects path traversal and nested symlink escapes without touching external files', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'brain-git-outside-'));
    try {
      writeFileSync(join(outside, 'outside.txt'), 'keep\n');
      symlinkSync(outside, join(repo, 'linked'), 'dir');
      await expect(stageFiles(repo, ['../outside.txt'])).rejects.toThrow('Path escapes');
      await expect(stageFiles(repo, ['linked/outside.txt'])).rejects.toThrow('Symlink escapes');
      await expect(stageFiles(repo, ['/absolute/path'])).rejects.toThrow('Invalid relative path');
      expect(readFileSync(join(outside, 'outside.txt'), 'utf8')).toBe('keep\n');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses discard when a safety backup cannot be created on an unborn HEAD', async () => {
    const unborn = mkdtempSync(join(tmpdir(), 'brain-git-unborn-'));
    try {
      execFileSync('git', ['init', '-b', 'main', unborn], { encoding: 'utf8' });
      writeFileSync(join(unborn, 'new.txt'), 'do not lose\n');
      await expect(discardFile(unborn, 'new.txt')).rejects.toThrow('no files were discarded');
      expect(readFileSync(join(unborn, 'new.txt'), 'utf8')).toBe('do not lose\n');
    } finally {
      rmSync(unborn, { recursive: true, force: true });
    }
  });
});

const prJson = JSON.stringify({
  number: 42,
  title: 'Improve workbench',
  state: 'OPEN',
  url: 'https://github.com/example/repository/pull/42',
  isDraft: false,
  headRefName: 'feature/workbench',
  baseRefName: 'main',
  statusCheckRollup: [
    {
      name: 'Tests',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      detailsUrl: 'https://github.com/example/repository/actions/runs/123456/job/1',
    },
  ],
  reviewThreads: {
    nodes: [
      {
        id: 'thread-open',
        isResolved: false,
        path: 'src/example.ts',
        line: 17,
        comments: {
          nodes: [{ author: { login: 'reviewer' }, body: 'Handle the empty case.', path: 'src/example.ts', line: 17 }],
        },
      },
      {
        id: 'thread-resolved',
        isResolved: true,
        path: 'src/old.ts',
        line: 4,
        comments: [],
      },
    ],
  },
});

describe('mocked GitHub CLI operations', () => {
  it('checks gh authentication and reports missing or unauthenticated CLI states', async () => {
    const authenticated: CommandRunner = vi.fn(() => Promise.resolve({ stdout: 'Logged in to github.com\n', stderr: '' }));
    await expect(checkGhAuth(repo, { runner: authenticated })).resolves.toMatchObject({ available: true, authenticated: true });

    const unauthenticated: CommandRunner = vi.fn(() => Promise.reject(new Error('not logged in')));
    await expect(checkGhAuth(repo, { runner: unauthenticated })).resolves.toMatchObject({ available: true, authenticated: false });

    const missing: CommandRunner = vi.fn(() => Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })));
    await expect(checkGhAuth(repo, { runner: missing })).resolves.toMatchObject({ available: false, authenticated: false });
  });

  it('validates PR checks and imports only unresolved review threads', async () => {
    const runner: CommandRunner = vi.fn(() => Promise.resolve({ stdout: prJson, stderr: '' }));
    const status = await getPrStatus(repo, runner);
    expect(status?.number).toBe(42);
    expect(status?.checks[0]).toMatchObject({ name: 'Tests', conclusion: 'FAILURE', runId: '123456' });

    const unresolved = await getUnresolvedPrReviewThreads(repo, runner);
    expect(unresolved.map((thread) => thread.id)).toEqual(['thread-open']);
    expect(unresolved[0]?.comments[0]).toMatchObject({ author: 'reviewer', line: 17 });
    expect(vi.mocked(runner).mock.calls[0]?.[1]).toContain('number,title,state,url,isDraft,headRefName,baseRefName,statusCheckRollup,reviewThreads');
  });

  it('returns null for malformed PR JSON instead of manufacturing a pull request', async () => {
    const runner: CommandRunner = () => Promise.resolve({ stdout: '{"number":"not-a-number"}', stderr: '' });
    await expect(getPrStatus(repo, runner)).resolves.toBeNull();
  });

  it('creates PRs with argument arrays and caps failed logs at 32 KiB', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const runner: CommandRunner = (command, args) => {
      calls.push({ command, args });
      if (args[0] === 'pr') return Promise.resolve({ stdout: 'https://github.com/example/repository/pull/43\n', stderr: '' });
      return Promise.resolve({ stdout: `${'x'.repeat(40_000)}\nfinal assertion failed\n`, stderr: '' });
    };

    await expect(createPr(repo, { title: 'Feature', body: 'Description', draft: true, base: 'main' }, runner)).resolves.toEqual({
      url: 'https://github.com/example/repository/pull/43',
      number: 43,
      title: 'Feature',
    });
    expect(calls[0]).toEqual({
      command: 'gh',
      args: ['pr', 'create', '--title', 'Feature', '--body', 'Description', '--draft', '--base', 'main'],
    });

    const logs = await fetchFailedCheckLogs(repo, '123456', runner);
    expect(logs.truncated).toBe(true);
    expect(Buffer.byteLength(logs.logs, 'utf8')).toBeLessThanOrEqual(32_768);
    expect(logs.logs).toContain('final assertion failed');
    expect(calls[1]?.args).toEqual(['run', 'view', '123456', '--log-failed']);
    await expect(fetchFailedCheckLogs(repo, '1;rm -rf /', runner)).rejects.toThrow('Invalid GitHub Actions run ID');
  });

  it('parses issue labels, authors, and comment counts for the existing Backlog consumer', async () => {
    const runner: CommandRunner = () => Promise.resolve({
      stdout: JSON.stringify([{ number: 7, title: 'Issue', url: 'https://example.invalid/7', labels: [{ name: 'bug' }], author: { login: 'octocat' }, comments: [{ body: 'one' }] }]),
      stderr: '',
    });
    await expect(listGitHubIssues(repo, undefined, runner)).resolves.toEqual([
      expect.objectContaining({ number: 7, labels: ['bug'], author: 'octocat', commentCount: 1, state: 'OPEN' }),
    ]);
  });
});

const validFinding = {
  file: 'src/example.ts',
  line: 17,
  severity: 'high',
  title: 'Empty input crashes',
  explanation: 'The first array item is read without checking whether it exists.',
  suggestedFix: 'Return early when the array is empty.',
};

describe('strict BugBot parsing and independent read-only review', () => {
  it('parses raw and fenced JSON and rejects malformed schema, paths, and severities', () => {
    const output = JSON.stringify({ findings: [validFinding] });
    expect(parseBugBotResponse(output)).toEqual({ ok: true, findings: [validFinding] });
    expect(parseBugBotResponse(`Review:\n\`\`\`json\n${output}\n\`\`\``)).toEqual({ ok: true, findings: [validFinding] });
    expect(parseBugBotResponse(JSON.stringify({ findings: [{ ...validFinding, extra: true }] })).ok).toBe(false);
    expect(parseBugBotResponse(JSON.stringify({ findings: [{ ...validFinding, severity: 'style' }] })).ok).toBe(false);
    expect(parseBugBotResponse(JSON.stringify({ findings: [{ ...validFinding, file: '../escape.ts' }] })).ok).toBe(false);
    expect(parseBugBotResponse('not json').ok).toBe(false);
  });

  it('builds a bounded strict-JSON review prompt', () => {
    const prompt = buildBugBotReviewPrompt({ diff: 'x'.repeat(2_000), maxDiffChars: 1_000 });
    expect(prompt).toContain('read-only code reviewer');
    expect(prompt).toContain('Respond ONLY with a single valid JSON object');
    expect(prompt).toContain('[diff truncated at 1000 chars]');
  });

  it('always selects an independent reviewer', () => {
    expect(selectBugBotReviewer('codex')).toBe('claude');
    expect(selectBugBotReviewer('claude', 'claude')).not.toBe('claude');
    expect(selectBugBotReviewer('claude', 'gemini')).toBe('gemini');
  });

  it('reviews tracked and untracked changes with a read-only independent worker', async () => {
    write('tracked.txt', 'const first = values[0].trim();\n');
    write('src/new.ts', 'export const value = items[0];\n');
    const requests: CliWorkerRequest[] = [];
    const workerRunner = vi.fn((request: CliWorkerRequest): Promise<CliWorkerResult> => {
      requests.push(request);
      return Promise.resolve({
        text: JSON.stringify({ findings: [validFinding] }),
        exitCode: 0,
        stderr: '',
      });
    });

    const result = await runBugBotReview(repo, {
      authorAgentId: 'kimi',
      reviewerAgentId: 'kimi',
      workerRunner,
    });
    expect(result.reviewerAgentId).toBe('claude');
    expect(result.findings).toEqual([validFinding]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      agent: 'claude',
      cwd: repo,
      permissionMode: 'read-only',
      sandbox: true,
      transport: 'cli',
    });
    expect(requests[0]?.prompt).toContain('tracked.txt');
    expect(requests[0]?.prompt).toContain('src/new.ts');
  });

  it('surfaces invalid reviewer output and skips the worker for a clean tree', async () => {
    const invalidWorker = vi.fn((): Promise<CliWorkerResult> => Promise.resolve({ text: 'not JSON', exitCode: 0, stderr: '' }));
    write('tracked.txt', 'needs review\n');
    await expect(runBugBotReview(repo, { workerRunner: invalidWorker })).rejects.toThrow('BugBot');

    await stageFiles(repo, ['tracked.txt']);
    await commitChanges(repo, 'clean review fixture');
    const cleanWorker = vi.fn((): Promise<CliWorkerResult> => Promise.resolve({ text: '{}', exitCode: 0, stderr: '' }));
    await expect(runBugBotReview(repo, { workerRunner: cleanWorker })).resolves.toMatchObject({ findings: [] });
    expect(cleanWorker).not.toHaveBeenCalled();
  });
});
