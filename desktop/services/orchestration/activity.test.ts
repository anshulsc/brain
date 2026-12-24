import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { OrchEvent } from '../../../shared/ipc/orchestration.js';
import { OrchestrationCoordinator } from './coordinator.js';
import { OrchestrationDb } from './db.js';

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 15));
  }
  expect(condition()).toBe(true);
}

function seedDispatch(db: OrchestrationDb, taskId = 'task'): { runId: string; dispatchId: string } {
  const created = db.createRun({
    objective: 'Activity test',
    tasks: [{ id: taskId, title: 'Exercise activity', spec: 'Stream events', agentId: 'kimi' }],
  });
  const dispatch = db.createDispatch({
    taskId,
    runId: created.run.id,
    agentId: 'kimi',
    token: 'token',
    worktreePath: null,
    branchName: null,
  });
  return { runId: created.run.id, dispatchId: dispatch.id };
}

describe('durable normalized agent activity', () => {
  it('replays monotonically increasing snapshots and incrementally resumes after a sequence', () => {
    const db = new OrchestrationDb(':memory:');
    try {
      const first = seedDispatch(db, 'first');
      const second = seedDispatch(db, 'second');
      const firstText = db.appendActivity({
        id: 'event:text:1',
        dispatchId: first.dispatchId,
        kind: 'assistant_delta',
        payload: { delta: 'Hello', turnId: 'turn-1' },
        createdAt: 100,
      });
      const duplicate = db.appendActivity({
        id: 'event:text:1',
        dispatchId: first.dispatchId,
        kind: 'assistant_delta',
        payload: { delta: 'Hello', turnId: 'turn-1' },
        createdAt: 999,
      });
      expect(duplicate.inserted).toBe(false);
      expect(duplicate.event).toEqual(firstText.event);

      db.appendActivity({
        id: 'event:tool:1',
        dispatchId: first.dispatchId,
        kind: 'tool_start',
        payload: {
          toolCallId: 'tool-stable-1',
          title: 'Read file',
          toolKind: 'read',
          status: 'in_progress',
          input: null,
          output: null,
          turnId: 'turn-1',
        },
      });
      db.appendActivity({
        id: 'event:other:1',
        dispatchId: second.dispatchId,
        kind: 'status',
        payload: { status: 'running', outcome: null, detail: null },
      });

      const snapshot = db.getActivitySince(first.dispatchId, 0);
      expect(snapshot.map((event) => event.sequence)).toEqual([1, 2]);
      expect(snapshot.map((event) => event.id)).toEqual(['event:text:1', 'event:tool:1']);
      expect(snapshot[0]?.createdAt).toBe(100);
      expect(db.getActivitySince(second.dispatchId, 0).map((event) => event.sequence)).toEqual([1]);
      expect(db.getActivitySince(first.dispatchId, 1)).toEqual([snapshot[1]]);
      expect(db.getActivitySince(first.dispatchId, 2)).toEqual([]);
      expect(() =>
        db.appendActivity({
          id: 'event:text:1',
          dispatchId: first.dispatchId,
          kind: 'assistant_delta',
          payload: { delta: 'Different', turnId: 'turn-1' },
        }),
      ).toThrow('activity_id_conflict');
    } finally {
      db.close();
    }
  });

  it('upgrades a legacy database and persists activity and sequences across reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-activity-migration-'));
    const dbPath = join(dir, 'legacy.sqlite');
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE runs (id TEXT PRIMARY KEY, objective TEXT NOT NULL, repo_path TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE tasks (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL, deps_json TEXT NOT NULL DEFAULT '[]', agent_id TEXT NOT NULL, model TEXT, worktree_mode TEXT NOT NULL DEFAULT 'none', status TEXT NOT NULL, outcome TEXT, summary TEXT, evidence TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE dispatches (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT NOT NULL, agent_id TEXT NOT NULL, token_hash TEXT NOT NULL, pid INTEGER, session_id TEXT, worktree_path TEXT, branch_name TEXT, status TEXT NOT NULL, last_output_tail TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        INSERT INTO runs VALUES ('run_old', 'Old run', NULL, 'active', 1, 1);
        INSERT INTO tasks VALUES ('task_old', 'run_old', 'Old task', 'Old spec', '[]', 'kimi', NULL, 'none', 'dispatched', NULL, NULL, NULL, 1, 1);
        INSERT INTO dispatches VALUES ('dispatch_old', 'task_old', 'run_old', 'kimi', 'hash', NULL, 'session_old', NULL, NULL, 'running', 'tail', 1, 1);
      `);
      legacy.close();

      const upgraded = new OrchestrationDb(dbPath);
      upgraded.appendActivity({
        id: 'event:migrated:1',
        dispatchId: 'dispatch_old',
        kind: 'assistant_delta',
        payload: { delta: 'Persisted', turnId: 'turn-old' },
      });
      upgraded.close();

      const reopened = new OrchestrationDb(dbPath);
      try {
        const replay = reopened.getActivitySince('dispatch_old', 0);
        expect(replay).toHaveLength(1);
        expect(replay[0]).toMatchObject({
          runId: 'run_old',
          dispatchId: 'dispatch_old',
          sessionId: 'session_old',
          sequence: 1,
          kind: 'assistant_delta',
          payload: { delta: 'Persisted' },
        });
        const next = reopened.appendActivity({
          dispatchId: 'dispatch_old',
          kind: 'status',
          payload: { status: 'settled', outcome: 'succeeded', detail: 'Done' },
        });
        expect(next.event.sequence).toBe(2);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists streamed ACP text, tools, permissions and compatible output tails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-activity-acp-'));
    const emitted: OrchEvent[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(dir, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(dir, 'bin'),
      onEvent: (event) => {
        emitted.push(event);
      },
      runWorker: (request) => {
        request.onOutput?.('Hello');
        request.onAcpEvent?.({ type: 'text', delta: 'Hello' });
        request.onAcpEvent?.({
          type: 'tool',
          event: {
            toolCallId: 'tool-1',
            title: 'Edit file',
            kind: 'edit',
            status: 'in_progress',
            phase: 'start',
          },
        });
        request.onAcpEvent?.({
          type: 'permission',
          event: {
            toolCallId: 'tool-1',
            title: 'Edit file',
            kind: 'edit',
            outcome: 'approved',
            optionId: 'allow',
          },
        });
        request.onAcpEvent?.({
          type: 'tool',
          event: {
            toolCallId: 'tool-1',
            title: 'Edit file',
            kind: 'edit',
            status: 'running',
            phase: 'update',
            input: '{"path":"a.ts"}',
          },
        });
        request.onAcpEvent?.({
          type: 'tool',
          event: {
            toolCallId: 'tool-1',
            title: 'Edit file',
            kind: 'edit',
            status: 'completed',
            phase: 'finish',
            output: 'Saved',
          },
        });
        request.onOutput?.('\n[ACP completed] Edit file\nSaved\n');
        return Promise.resolve({
          text: 'Hello',
          sessionId: 'session-acp',
          exitCode: 0,
          stderr: '',
        });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Persist ACP activity',
        repoPath: dir,
        tasks: [{ title: 'Stream', spec: 'Use tools', agentId: 'kimi' }],
        transport: 'acp',
      });
      await waitFor(() => coordinator.getRun(created.run.id)?.run.status === 'completed');
      const dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      expect(dispatch).toBeDefined();
      if (!dispatch) return;
      await waitFor(
        () =>
          coordinator
            .getRun(created.run.id)
            ?.dispatches[0]?.lastOutputTail.includes('[ACP completed]') === true,
      );
      const replay = coordinator.db.getActivitySince(dispatch.id, 0);
      expect(replay.map((event) => event.kind)).toEqual(
        expect.arrayContaining([
          'status',
          'user_delta',
          'assistant_delta',
          'tool_start',
          'permission',
          'tool_update',
          'tool_finish',
        ]),
      );
      const toolPayloads = replay.flatMap((event) =>
        event.kind === 'tool_start' || event.kind === 'tool_update' || event.kind === 'tool_finish'
          ? [event.payload]
          : [],
      );
      expect(toolPayloads).toHaveLength(3);
      expect(new Set(toolPayloads.map((payload) => payload.toolCallId))).toEqual(
        new Set(['tool-1']),
      );
      expect(replay.map((event) => event.sequence)).toEqual(
        Array.from({ length: replay.length }, (_, index) => index + 1),
      );
      const activityEmissions = emitted.filter((event) => event.kind === 'activity-event');
      expect(activityEmissions.map((event) => event.event.id)).toEqual(
        replay.map((event) => event.id),
      );
      expect(coordinator.getRun(created.run.id)?.dispatches[0]?.lastOutputTail).toContain(
        '[ACP completed]',
      );
      expect(
        coordinator
          .getRun(created.run.id)
          ?.messages.some((message) => message.body.includes('Hello')),
      ).toBe(true);
    } finally {
      coordinator.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not turn an unfinished ACP tool into a successful outcome', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-activity-unfinished-'));
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(dir, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(dir, 'bin'),
      runWorker: (request) => {
        request.onAcpEvent?.({
          type: 'tool',
          event: {
            toolCallId: 'tool-open',
            title: 'Delete file',
            kind: 'delete',
            status: 'in_progress',
            phase: 'start',
          },
        });
        return Promise.resolve({
          text: 'Stopped mid-action',
          sessionId: 'session-open',
          exitCode: 0,
          stderr: '',
        });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Interrupt an action',
        repoPath: dir,
        tasks: [{ title: 'Act', spec: 'Start a tool', agentId: 'kimi' }],
        transport: 'acp',
      });
      await waitFor(() => coordinator.getRun(created.run.id)?.run.status === 'failed');
      const detail = coordinator.getRun(created.run.id);
      const dispatch = detail?.dispatches[0];
      expect(detail?.tasks[0]?.outcome).toBe('failed');
      expect(detail?.tasks[0]?.outcome).not.toBe('succeeded');
      expect(dispatch).toBeDefined();
      if (!dispatch) return;
      const replay = coordinator.db.getActivitySince(dispatch.id, 0);
      const unknown = replay.find((event) => event.kind === 'outcome_unknown');
      expect(unknown).toMatchObject({
        kind: 'outcome_unknown',
        payload: { reason: 'unfinished_tool', toolCallId: 'tool-open' },
      });
      expect(
        replay.some((event) => event.kind === 'status' && event.payload.outcome === 'succeeded'),
      ).toBe(false);
    } finally {
      coordinator.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records outcome_unknown and stopped status when an active tool is cancelled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-activity-cancel-'));
    let markStarted = (): void => {};
    const started = new Promise<void>((resolvePromise) => {
      markStarted = resolvePromise;
    });
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(dir, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(dir, 'bin'),
      runWorker: (request) => {
        request.onAcpEvent?.({
          type: 'tool',
          event: {
            toolCallId: 'tool-cancelled',
            title: 'Write file',
            kind: 'edit',
            status: 'in_progress',
            phase: 'start',
          },
        });
        markStarted();
        return new Promise<never>((_resolve, reject) => {
          request.signal?.addEventListener(
            'abort',
            () => {
              request.onAcpEvent?.({ type: 'error', message: 'Cancelled.' });
              reject(new Error('Cancelled.'));
            },
            { once: true },
          );
        });
      },
    });
    try {
      const createdPromise = coordinator.createRun({
        objective: 'Cancel an action',
        repoPath: dir,
        tasks: [{ title: 'Act', spec: 'Wait in a tool', agentId: 'kimi' }],
        transport: 'acp',
      });
      await started;
      const created = await createdPromise;
      const dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      expect(dispatch).toBeDefined();
      if (!dispatch) return;
      coordinator.cancelRun(created.run.id);
      await waitFor(() =>
        coordinator.db
          .getActivitySince(dispatch.id, 0)
          .some((event) => event.kind === 'status' && event.payload.status === 'stopped'),
      );
      const detail = coordinator.getRun(created.run.id);
      const replay = coordinator.db.getActivitySince(dispatch.id, 0);
      expect(detail?.run.status).toBe('cancelled');
      expect(detail?.tasks[0]?.outcome).toBeNull();
      expect(
        replay.some(
          (event) =>
            event.kind === 'outcome_unknown' && event.payload.toolCallId === 'tool-cancelled',
        ),
      ).toBe(true);
      expect(
        replay.some((event) => event.kind === 'status' && event.payload.outcome === 'succeeded'),
      ).toBe(false);
    } finally {
      coordinator.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records verification and checkpoint transitions on existing lifecycle paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-activity-lifecycle-'));
    const repo = join(dir, 'repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'tracked.txt'), 'before\n');
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repo });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Brain Test',
        '-c',
        'user.email=brain@test.local',
        'commit',
        '-m',
        'initial',
      ],
      {
        cwd: repo,
        stdio: 'ignore',
      },
    );
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(dir, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(dir, 'bin'),
      runWorker: () =>
        Promise.resolve({ text: 'Done', sessionId: 'session-verify', exitCode: 0, stderr: '' }),
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Lifecycle activity',
        repoPath: repo,
        tasks: [{ title: 'Verify', spec: 'Run checks', agentId: 'kimi', verifyCommands: ['true'] }],
      });
      await waitFor(() => coordinator.getRun(created.run.id)?.run.status === 'completed', 8_000);
      const detail = coordinator.getRun(created.run.id);
      const dispatch = detail?.dispatches[0];
      const checkpoint = detail?.checkpoints[0];
      expect(dispatch).toBeDefined();
      expect(checkpoint).toBeDefined();
      if (!dispatch || !checkpoint) return;
      await coordinator.restoreCheckpoint(checkpoint.id);
      const replay = coordinator.db.getActivitySince(dispatch.id, 0);
      expect(
        replay
          .filter((event) => event.kind === 'verification')
          .map((event) => event.payload.state.status),
      ).toEqual(['running', 'passed']);
      expect(
        replay.some(
          (event) =>
            event.kind === 'checkpoint' &&
            event.payload.checkpointId === checkpoint.id &&
            event.payload.action === 'created',
        ),
      ).toBe(true);
      expect(
        replay.some(
          (event) =>
            event.kind === 'checkpoint' &&
            event.payload.checkpointId === checkpoint.id &&
            event.payload.action === 'restored',
        ),
      ).toBe(true);
      expect(
        replay.some(
          (event) =>
            event.kind === 'checkpoint' &&
            event.payload.action === 'created' &&
            event.payload.label.startsWith('Safety backup'),
        ),
      ).toBe(true);
    } finally {
      coordinator.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
