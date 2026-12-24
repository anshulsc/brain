import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { OrchestrationCoordinator } from './coordinator.js';
import { OrchestrationDb } from './db.js';
import { OrchSocketServer } from './socketServer.js';
import { shouldIgnoreWatchPath, WorkspaceWatcher } from './watcher.js';
import {
  createWorkspaceEntry,
  listWorkspaceTree,
  listWorktreeFiles,
  readWorkspaceFileFull,
  readWorktreeFile,
  renameWorkspaceEntry,
  searchWorkspaceFiles,
  writeWorkspaceFile,
} from './worktree.js';

describe('OrchestrationDb (node:sqlite DAG, mailbox, gates)', () => {
  it('promotes dependent tasks in topological order and converges cleanly', () => {
    const db = new OrchestrationDb(':memory:');
    try {
      const detail = db.createRun({
        objective: 'Ship feature X',
        tasks: [
          { id: 't1', title: 'Audit', spec: 'Read code', agentId: 'kimi' },
          { id: 't2', title: 'Implement', spec: 'Write code', deps: ['t1'], agentId: 'claude' },
        ],
      });
      expect(detail.tasks.map((t) => [t.id, t.status])).toEqual([['t1', 'ready'], ['t2', 'pending']]);

      const d1 = db.createDispatch({
        taskId: 't1', runId: detail.run.id, agentId: 'kimi',
        token: 'secret-1', worktreePath: null, branchName: null,
      });
      expect(db.verifyDispatchToken(d1.id, 'secret-1')).not.toBeNull();
      expect(db.verifyDispatchToken(d1.id, 'wrong-token')).toBeNull();

      const settled = db.settleDispatch({
        dispatchId: d1.id, outcome: 'succeeded', summary: 'Audit done', evidence: 'Checked 4 files',
      });
      expect(settled.newlyReady.map((t) => t.id)).toEqual(['t2']);
      expect(settled.convergence).toBe('active');
      // Settled dispatch is fenced from reporting again.
      expect(() => db.settleDispatch({ dispatchId: d1.id, outcome: 'failed', summary: 'Late', evidence: '' }))
        .toThrow('consumer_fenced');

      const d2 = db.createDispatch({
        taskId: 't2', runId: detail.run.id, agentId: 'claude',
        token: 'secret-2', worktreePath: null, branchName: null,
      });
      const final = db.settleDispatch({
        dispatchId: d2.id, outcome: 'succeeded', summary: 'Implemented', evidence: 'Tests pass',
      });
      expect(final.convergence).toBe('all-done');
      expect(db.getRunDetail(detail.run.id)?.run.status).toBe('completed');
    } finally {
      db.close();
    }
  });

  it('rejects cyclic task DAGs and unknown dependencies', () => {
    const db = new OrchestrationDb(':memory:');
    try {
      expect(() => db.createRun({
        objective: 'Cyclic',
        tasks: [
          { id: 'a', title: 'A', spec: 'A', deps: ['b'], agentId: 'kimi' },
          { id: 'b', title: 'B', spec: 'B', deps: ['a'], agentId: 'kimi' },
        ],
      })).toThrow('cycle');
      expect(() => db.createRun({
        objective: 'Missing dep',
        tasks: [{ id: 'a', title: 'A', spec: 'A', deps: ['ghost'], agentId: 'kimi' }],
      })).toThrow('unknown task');
    } finally {
      db.close();
    }
  });

  it('enforces read-only modes and drains queued prompts in FIFO order with cancellation', () => {
    const db = new OrchestrationDb(':memory:');
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const detail = db.createRun({
        objective: 'Review then implement',
        tasks: [{
          id: 'plan',
          title: 'Plan',
          spec: 'Inspect only',
          agentId: 'kimi',
          mode: 'plan',
          permissionMode: 'full-access',
        }],
      });
      expect(detail.tasks[0]?.mode).toBe('plan');
      expect(detail.tasks[0]?.permissionMode).toBe('read-only');
      const dispatch = db.createDispatch({
        taskId: 'plan', runId: detail.run.id, agentId: 'kimi',
        token: 'token', worktreePath: null, branchName: null,
      });
      const first = db.queuePrompt(dispatch.id, 'First queued turn');
      const second = db.queuePrompt(dispatch.id, 'Second queued turn');
      const cancelled = db.queuePrompt(dispatch.id, 'Cancelled queued turn');
      expect(db.cancelQueuedPrompt(cancelled.id)).toBe(detail.run.id);
      expect(db.getRunDetail(detail.run.id)?.queuedPrompts.map((prompt) => prompt.id)).toEqual([
        first.id,
        second.id,
      ]);
      expect(db.takeNextQueuedPrompt(dispatch.id)?.text).toBe('First queued turn');
      expect(db.takeNextQueuedPrompt(dispatch.id)?.text).toBe('Second queued turn');
      expect(db.takeNextQueuedPrompt(dispatch.id)).toBeNull();
      expect(db.updateTaskMode(dispatch.id, 'code', 'execution-model')).toBe(true);
      expect(db.getTask('plan')).toMatchObject({ mode: 'code', permissionMode: 'workspace-write', model: 'execution-model' });
    } finally {
      now.mockRestore();
      db.close();
    }
  });

  it('blocks tasks on decision gates, detects stuck DAGs, and unblocks on owner resolution', () => {
    const db = new OrchestrationDb(':memory:');
    try {
      const detail = db.createRun({
        objective: 'Deploy',
        tasks: [{ id: 't1', title: 'Push', spec: 'Request gate first', agentId: 'codex' }],
      });
      const disp = db.createDispatch({
        taskId: 't1', runId: detail.run.id, agentId: 'codex',
        token: 'tok', worktreePath: null, branchName: null,
      });
      const gate = db.openDecisionGate({ dispatchId: disp.id, question: 'Approve release?' });
      expect(gate.status).toBe('pending');
      expect(db.evaluateDagConvergence(detail.run.id)).toBe('stuck');

      const resolved = db.resolveDecisionGate(gate.id, true, 'Go ahead');
      expect(resolved?.status).toBe('approved');
      expect(db.evaluateDagConvergence(detail.run.id)).toBe('active');
      const inbox = db.consumeUnreadMessages(disp.id);
      expect(inbox).toHaveLength(1);
      expect(inbox[0]?.body).toBe('Go ahead');
    } finally {
      db.close();
    }
  });
});

describe('OrchSocketServer + Coordinator end-to-end', () => {
  it('authenticates worker callbacks, promotes dependent DAG tasks, and resolves decision gates', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-test-'));
    const cliScript = resolve('scripts/brain-orch-cli.mjs');
    const seenGates: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: cliScript,
      shimDir: join(tempDir, 'bin'),
      onEvent: (event) => {
        if (event.kind === 'gate-opened') seenGates.push(event.gateId);
      },
      runWorker: (request) => {
        const dispatchId = request.env?.BRAIN_DISPATCH_ID ?? '';
        const token = request.env?.BRAIN_ORCH_TOKEN ?? '';
        // Step 2 requests a decision gate on first turn, then settles on resume after owner approval.
        if (request.agent === 'claude' && !request.sessionId) {
          const gateRes = coordinator.socketServer.handleRawRequest(JSON.stringify({
            method: 'gate',
            dispatchId,
            token,
            params: { question: 'Approve building step2?' },
          }));
          expect(gateRes.ok).toBe(true);
          return Promise.resolve({ text: 'Waiting for gate', sessionId: 'sess_claude_1', exitCode: 0, stderr: '' });
        }
        const doneRes = coordinator.socketServer.handleRawRequest(JSON.stringify({
          method: 'done',
          dispatchId,
          token,
          params: { outcome: 'succeeded', summary: `Done ${request.agent}`, evidence: 'unit verified' },
        }));
        expect(doneRes.ok).toBe(true);
        return Promise.resolve({ text: `Finished ${request.agent}`, sessionId: `sess_${request.agent}`, exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Two-stage gated pipeline',
        tasks: [
          { id: 'step1', title: 'Research', spec: 'Gather info', agentId: 'kimi' },
          { id: 'step2', title: 'Build', spec: 'Implement', deps: ['step1'], agentId: 'claude' },
        ],
      });
      const gateDeadline = Date.now() + 3_000;
      while (Date.now() < gateDeadline && seenGates.length === 0) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(seenGates).toHaveLength(1);
      const gateId = seenGates[0] ?? '';
      expect(coordinator.getRun(created.run.id)?.convergence).toBe('stuck');

      coordinator.resolveGate(gateId, true, 'Approved in test');

      const doneDeadline = Date.now() + 3_000;
      while (Date.now() < doneDeadline) {
        const latest = coordinator.getRun(created.run.id);
        if (latest && latest.run.status !== 'active') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const final = coordinator.getRun(created.run.id);
      expect(final?.run.status).toBe('completed');
      expect(final?.tasks.every((t) => t.status === 'completed')).toBe(true);
      expect(final?.messages.filter((m) => m.kind === 'worker_done')).toHaveLength(2);
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('drains queued prompts after successful settlement and approves plans into coder mode', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-queue-'));
    const seenPrompts: string[] = [];
    const seenPermissions: (string | undefined)[] = [];
    const seenSandbox: (boolean | undefined)[] = [];
    let releaseFirst = (): void => {};
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenPrompts.push(request.prompt);
        seenPermissions.push(request.permissionMode);
        seenSandbox.push(request.sandbox);
        const finish = (): { text: string; sessionId: string; exitCode: number; stderr: string } => {
          coordinator.socketServer.handleRawRequest(JSON.stringify({
            method: 'done',
            dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
            token: request.env?.BRAIN_ORCH_TOKEN ?? '',
            params: { outcome: 'succeeded', summary: 'Turn complete', evidence: '' },
          }));
          return { text: 'Turn complete', sessionId: 'sess_plan', exitCode: 0, stderr: '' };
        };
        return seenPrompts.length === 1 ? firstTurn.then(finish) : Promise.resolve(finish());
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Plan implementation',
        tasks: [{
          id: 'plan', title: 'Plan', spec: 'Make a plan', agentId: 'kimi',
          mode: 'plan', permissionMode: 'full-access', worktreeMode: 'none',
        }],
      });
      let dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      const startDeadline = Date.now() + 3_000;
      while (!dispatch && Date.now() < startDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      }
      expect(dispatch).toBeDefined();
      if (!dispatch) return;
      expect(() => coordinator.approveTaskPlan(dispatch.id)).toThrow('must finish successfully');
      const restricted = coordinator.updateTaskPermission(created.run.id, 'plan', 'full-access');
      expect(restricted?.tasks[0]?.permissionMode).toBe('read-only');
      coordinator.queueDispatchPrompt(dispatch.id, 'First queued next turn');
      coordinator.queueDispatchPrompt(dispatch.id, 'Second queued next turn');
      expect(coordinator.getRun(created.run.id)?.queuedPrompts).toHaveLength(2);
      releaseFirst();
      const drainDeadline = Date.now() + 3_000;
      while (Date.now() < drainDeadline && seenPrompts.length < 3) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(seenPrompts).toHaveLength(3);
      expect(seenPrompts[1]).toBe('First queued next turn');
      expect(seenPrompts[2]).toBe('Second queued next turn');
      expect(seenPermissions).toEqual(['read-only', 'read-only', 'read-only']);
      expect(seenSandbox).toEqual([true, true, true]);
      expect(coordinator.getRun(created.run.id)?.run.status).toBe('completed');

      coordinator.approveTaskPlan(dispatch.id, 'execution-model');
      const approvalDeadline = Date.now() + 3_000;
      while (Date.now() < approvalDeadline && seenPrompts.length < 4) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(seenPrompts[3]).toContain('owner approved this plan');
      expect(seenPermissions[3]).toBe('workspace-write');
      expect(coordinator.getRun(created.run.id)?.tasks[0]).toMatchObject({
        mode: 'code', permissionMode: 'workspace-write', model: 'execution-model',
      });
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps mid-turn steering in the mailbox and dispatches only the next queued prompt', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-steer-queue-'));
    const seenPrompts: string[] = [];
    let releaseFirst = (): void => {};
    const firstTurn = new Promise<void>((resolvePromise) => { releaseFirst = resolvePromise; });
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenPrompts.push(request.prompt);
        const finish = (): { text: string; sessionId: string; exitCode: number; stderr: string } => {
          if (seenPrompts.length === 1) {
            const checked = coordinator.socketServer.handleRawRequest(JSON.stringify({
              method: 'check',
              dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
              token: request.env?.BRAIN_ORCH_TOKEN ?? '',
              params: {},
            }));
            expect(JSON.stringify(checked)).toContain('Immediate course correction');
          }
          coordinator.socketServer.handleRawRequest(JSON.stringify({
            method: 'done',
            dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
            token: request.env?.BRAIN_ORCH_TOKEN ?? '',
            params: { outcome: 'succeeded', summary: 'Turn complete', evidence: '' },
          }));
          return { text: 'Turn complete', sessionId: 'sess_steer', exitCode: 0, stderr: '' };
        };
        return seenPrompts.length === 1 ? firstTurn.then(finish) : Promise.resolve(finish());
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Steer and queue',
        tasks: [{ id: 'chat', title: 'Chat', spec: 'Start the first turn', agentId: 'kimi' }],
      });
      let dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      const startDeadline = Date.now() + 3_000;
      while ((!dispatch || seenPrompts.length === 0) && Date.now() < startDeadline) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
        dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      }
      expect(dispatch).toBeDefined();
      if (!dispatch) return;

      coordinator.steerDispatch(dispatch.id, 'Immediate course correction');
      coordinator.queueDispatchPrompt(dispatch.id, 'Queued follow-up');
      const cancelled = coordinator.queueDispatchPrompt(dispatch.id, 'Do not run this');
      const cancelledId = cancelled?.queuedPrompts.find((prompt) => prompt.text === 'Do not run this')?.id;
      expect(cancelledId).toBeDefined();
      if (cancelledId) coordinator.cancelQueuedPrompt(cancelledId);
      expect(seenPrompts).toHaveLength(1);
      expect(coordinator.getRun(created.run.id)?.messages).toContainEqual(
        expect.objectContaining({ kind: 'steer', body: 'Immediate course correction', dispatchId: dispatch.id }),
      );

      releaseFirst();
      const drainDeadline = Date.now() + 3_000;
      while (Date.now() < drainDeadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 15));
      }
      expect(seenPrompts).toHaveLength(2);
      expect(seenPrompts[0]).toContain('brain-orch check');
      expect(seenPrompts[1]).toBe('Queued follow-up');
      expect(seenPrompts).not.toContain('Immediate course correction');
      expect(seenPrompts).not.toContain('Do not run this');
      expect(coordinator.getRun(created.run.id)?.queuedPrompts).toEqual([]);
      expect(coordinator.getRun(created.run.id)?.run.status).toBe('completed');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('does not resume a waiting decision gate through mid-turn steering', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-gated-steer-'));
    const seenPrompts: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenPrompts.push(request.prompt);
        if (seenPrompts.length === 1) {
          coordinator.socketServer.handleRawRequest(JSON.stringify({
            method: 'gate',
            dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
            token: request.env?.BRAIN_ORCH_TOKEN ?? '',
            params: { question: 'Approve the next action?' },
          }));
        } else {
          coordinator.socketServer.handleRawRequest(JSON.stringify({
            method: 'done',
            dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
            token: request.env?.BRAIN_ORCH_TOKEN ?? '',
            params: { outcome: 'succeeded', summary: 'Approved turn complete', evidence: '' },
          }));
        }
        return Promise.resolve({ text: 'Waiting', sessionId: 'sess_gate', exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Gated steering',
        tasks: [{ id: 'gated', title: 'Gated', spec: 'Wait for approval', agentId: 'kimi' }],
      });
      const gateDeadline = Date.now() + 3_000;
      let gate = coordinator.getRun(created.run.id)?.gates[0];
      while (!gate && Date.now() < gateDeadline) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 15));
        gate = coordinator.getRun(created.run.id)?.gates[0];
      }
      const dispatch = coordinator.getRun(created.run.id)?.dispatches[0];
      expect(gate?.status).toBe('pending');
      expect(dispatch?.status).toBe('waiting_gate');
      if (!gate || !dispatch) return;

      coordinator.steerDispatch(dispatch.id, 'Consider this after approval');
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      expect(seenPrompts).toHaveLength(1);
      expect(coordinator.getRun(created.run.id)?.gates[0]?.status).toBe('pending');

      coordinator.resolveGate(gate.id, true);
      const doneDeadline = Date.now() + 3_000;
      while (Date.now() < doneDeadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 15));
      }
      expect(seenPrompts).toHaveLength(2);
      expect(coordinator.getRun(created.run.id)?.run.status).toBe('completed');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects unauthorized socket RPC calls with invalid tokens', () => {
    const db = new OrchestrationDb(':memory:');
    const server = new OrchSocketServer(db, {
      onWorkerDone: () => undefined,
      onWorkerQuestion: () => undefined,
      onDecisionGate: () => undefined,
    });
    try {
      const res = server.handleRawRequest(JSON.stringify({
        method: 'check',
        dispatchId: 'disp_fake',
        token: 'bad-token',
        params: {},
      }));
      expect(res.ok).toBe(false);
      expect(String(res.error)).toContain('unauthorized');
    } finally {
      server.close();
      db.close();
    }
  });

  it('lists workspace files and blocks path traversal and symlink escapes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-wt-files-'));
    const outside = mkdtempSync(join(tmpdir(), 'brain-wt-outside-'));
    try {
      writeFileSync(join(dir, 'hello.ts'), 'export const x = 1;\n', 'utf8');
      writeFileSync(join(outside, 'secret.txt'), 'top-secret', 'utf8');
      symlinkSync(join(outside, 'secret.txt'), join(dir, 'leak.txt'));
      const files = await listWorktreeFiles(dir);
      expect(files).toContain('hello.ts');
      const content = readWorktreeFile(dir, 'hello.ts');
      expect(content?.content).toContain('export const x = 1;');
      expect(() => readWorktreeFile(dir, '../etc/passwd')).toThrow('escapes');
      expect(() => readWorktreeFile(dir, 'leak.txt')).toThrow('escapes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('supports jailed IDE tree, read/write with conflict detection, create/rename, and content search', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-ide-ws-'));
    const outside = mkdtempSync(join(tmpdir(), 'brain-ide-outside-'));
    try {
      createWorkspaceEntry(dir, 'src', 'dir');
      createWorkspaceEntry(dir, 'src/demo.ts', 'file');
      const written = writeWorkspaceFile(dir, 'src/demo.ts', 'export const greeting = "hello orca";\n');
      expect(written.saved).toBe(true);
      if (!written.saved) throw new Error('expected save');

      const tree = await listWorkspaceTree(dir);
      expect(tree.map((e) => e.path)).toEqual(['src', 'src/demo.ts']);

      const loaded = readWorkspaceFileFull(dir, 'src/demo.ts');
      expect(loaded?.content).toContain('hello orca');
      expect(loaded?.binary).toBe(false);

      // External conflict check when expectedMtimeMs is stale.
      const staleConflict = writeWorkspaceFile(dir, 'src/demo.ts', 'mine', (loaded?.mtimeMs ?? 0) - 5_000);
      expect(staleConflict.saved).toBe(false);
      if (staleConflict.saved) throw new Error('expected conflict');
      expect(staleConflict.conflict).toBe(true);
      expect(staleConflict.diskContent).toContain('hello orca');

      // Matching mtime succeeds.
      const okSave = writeWorkspaceFile(dir, 'src/demo.ts', 'export const greeting = "saved";\n', loaded?.mtimeMs);
      expect(okSave.saved).toBe(true);

      // Search matches line & column cleanly.
      const hits = await searchWorkspaceFiles(dir, 'SAVED');
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ path: 'src/demo.ts', line: 1 });

      // Rename updates on disk; traversal & symlink escape are blocked.
      renameWorkspaceEntry(dir, 'src/demo.ts', 'src/renamed.ts');
      expect(readWorkspaceFileFull(dir, 'src/renamed.ts')?.content).toContain('saved');
      expect(() => writeWorkspaceFile(dir, '../escape.ts', 'nope')).toThrow('escapes');
      writeFileSync(join(outside, 'target.txt'), 'outside', 'utf8');
      symlinkSync(join(outside, 'target.txt'), join(dir, 'bad-link.txt'));
      expect(() => writeWorkspaceFile(dir, 'bad-link.txt', 'overwrite')).toThrow('escapes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('namespaces colliding task IDs across consecutive runs and generates an ELECTRON_RUN_AS_NODE shim', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-multi-'));
    const cliScript = resolve('scripts/brain-orch-cli.mjs');
    const seenModels: (string | undefined)[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: cliScript,
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenModels.push(request.model);
        const dispatchId = request.env?.BRAIN_DISPATCH_ID ?? '';
        const token = request.env?.BRAIN_ORCH_TOKEN ?? '';
        coordinator.socketServer.handleRawRequest(JSON.stringify({
          method: 'done',
          dispatchId,
          token,
          params: { outcome: 'succeeded', summary: 'ok', evidence: '' },
        }));
        return Promise.resolve({ text: 'ok', sessionId: 'sess_1', exitCode: 0, stderr: '' });
      },
    });
    try {
      const first = await coordinator.createRun({
        objective: 'First run',
        tasks: [{ id: 'w1', title: 'Step 1', spec: 'A', agentId: 'claude', model: 'claude-opus-5-5' }],
      });
      const second = await coordinator.createRun({
        objective: 'Second run with same local IDs',
        tasks: [
          { id: 'w1', title: 'Step 1', spec: 'A', agentId: 'kimi' },
          { id: 'w2', title: 'Step 2', spec: 'B', deps: ['w1'], agentId: 'claude' },
        ],
      });
      expect(second.tasks).toHaveLength(2);
      expect(second.tasks[0]?.id).not.toBe(first.tasks[0]?.id);
      expect(second.tasks[1]?.deps).toEqual([second.tasks[0]?.id]);

      const shim = readFileSync(join(tempDir, 'bin', 'brain-orch'), 'utf8');
      expect(shim).toContain('ELECTRON_RUN_AS_NODE=1');

      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(first.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }
      const firstDisp = coordinator.getRun(first.run.id)?.dispatches[0];
      expect(firstDisp).toBeDefined();
      if (firstDisp) {
        coordinator.steerDispatch(firstDisp.id, 'Double-check edge cases');
        const steerDeadline = Date.now() + 3_000;
        while (Date.now() < steerDeadline && seenModels.filter((m) => m === 'claude-opus-5-5').length < 2) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(seenModels.filter((m) => m === 'claude-opus-5-5').length).toBeGreaterThanOrEqual(2);
      }
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('deletes runs cleanly with SQLite cascade, managed worktree cleanup, and run-deleted event', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-del-'));
    const worktreesRoot = join(tempDir, 'wt');
    const cliScript = resolve('scripts/brain-orch-cli.mjs');
    const deletedEvents: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot,
      cliScriptPath: cliScript,
      shimDir: join(tempDir, 'bin'),
      onEvent: (event) => {
        if (event.kind === 'run-deleted') deletedEvents.push(event.runId);
      },
      runWorker: (request) => {
        const dispatchId = request.env?.BRAIN_DISPATCH_ID ?? '';
        const token = request.env?.BRAIN_ORCH_TOKEN ?? '';
        coordinator.socketServer.handleRawRequest(JSON.stringify({
          method: 'done',
          dispatchId,
          token,
          params: { outcome: 'succeeded', summary: 'done', evidence: 'ok' },
        }));
        return Promise.resolve({ text: 'ok', sessionId: 'sess_del', exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Delete me cleanly',
        tasks: [{ id: 'w1', title: 'Task 1', spec: 'Run once', agentId: 'kimi' }],
      });
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }

      // Simulate a second ready task with a managed worktree directory tied to a dispatch.
      const managedWt = join(worktreesRoot, 'wt-managed-test');
      mkdirSync(managedWt, { recursive: true });
      writeFileSync(join(managedWt, 'temp.txt'), 'cleanup', 'utf8');
      const runWithWt = coordinator.db.createRun({
        objective: 'Delete with worktree',
        tasks: [{ id: 'wt1', title: 'Task WT', spec: 'Managed wt', agentId: 'kimi' }],
      });
      coordinator.db.createDispatch({
        taskId: runWithWt.tasks[0]?.id ?? 'wt1',
        runId: runWithWt.run.id,
        agentId: 'kimi',
        token: 'tok-wt',
        worktreePath: managedWt,
        branchName: 'brain/test-del',
      });
      expect(existsSync(managedWt)).toBe(true);

      expect(coordinator.deleteRun(created.run.id)).toBe(true);
      expect(coordinator.deleteRun(runWithWt.run.id)).toBe(true);
      expect(coordinator.getRun(created.run.id)).toBeNull();
      expect(coordinator.getRun(runWithWt.run.id)).toBeNull();
      expect(coordinator.listRuns().some((r) => r.id === created.run.id || r.id === runWithWt.run.id)).toBe(false);
      expect(existsSync(managedWt)).toBe(false);
      expect(deletedEvents).toEqual([created.run.id, runWithWt.run.id]);
      expect(coordinator.deleteRun(created.run.id)).toBe(false);
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('persists task permissionMode and applies mid-session permission updates on follow-up turns', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-perm-'));
    const cliScript = resolve('scripts/brain-orch-cli.mjs');
    const seenPerms: (string | undefined)[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: cliScript,
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenPerms.push(request.permissionMode);
        const dispatchId = request.env?.BRAIN_DISPATCH_ID ?? '';
        const token = request.env?.BRAIN_ORCH_TOKEN ?? '';
        coordinator.socketServer.handleRawRequest(JSON.stringify({
          method: 'done',
          dispatchId,
          token,
          params: { outcome: 'succeeded', summary: 'done', evidence: 'ok' },
        }));
        return Promise.resolve({ text: 'ok', sessionId: 'sess_perm', exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Permission test',
        tasks: [
          {
            id: 'p1',
            title: 'Plan first',
            spec: 'Analyze codebase',
            agentId: 'claude',
            permissionMode: 'read-only',
          },
        ],
      });
      expect(created.tasks[0]?.permissionMode).toBe('read-only');
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(seenPerms[0]).toBe('read-only');

      const taskId = created.tasks[0]?.id ?? 'p1';
      const updated = coordinator.updateTaskPermission(created.run.id, taskId, 'full-access');
      expect(updated?.tasks[0]?.permissionMode).toBe('full-access');

      const disp = updated?.dispatches[0];
      expect(disp).toBeDefined();
      if (disp) {
        coordinator.steerDispatch(disp.id, 'Now apply the fix');
        const steerDeadline = Date.now() + 3_000;
        while (Date.now() < steerDeadline && seenPerms.length < 2) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(seenPerms[1]).toBe('full-access');
      }
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('persists full multi-line answers across initial and follow-up turns without truncation', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-answers-'));
    const cliScript = resolve('scripts/brain-orch-cli.mjs');
    let turn = 0;
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: cliScript,
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        turn += 1;
        if (turn === 1) {
          request.onOutput?.('{"type":"assistant","message":{"content":[{"type":"text","text":"First turn output"}]}}\n');
          return Promise.resolve({
            text: '# Audit Summary\n\n- Found 3 issues in `src/app.ts`\n- Fixed all of them cleanly.',
            sessionId: 'sess_answers',
            exitCode: 0,
            stderr: '',
          });
        }
        request.onOutput?.('{"type":"result","result":"Follow-up complete with verified tests."}\n');
        return Promise.resolve({
          text: '## Follow-up Verification\n\nAll 88 test suites passed without regressions.',
          sessionId: 'sess_answers',
          exitCode: 0,
          stderr: '',
        });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Full answer test',
        tasks: [{ id: 'a1', title: 'Audit', spec: 'Audit the repo', agentId: 'claude' }],
      });
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }
      const afterTurn1 = coordinator.getRun(created.run.id);
      expect(afterTurn1?.tasks[0]?.summary).toContain('Fixed all of them cleanly.');
      expect(afterTurn1?.messages.filter((m) => m.kind === 'worker_done')[0]?.body).toContain(
        'Found 3 issues in `src/app.ts`',
      );

      const disp = afterTurn1?.dispatches[0];
      expect(disp).toBeDefined();
      if (disp) {
        coordinator.steerDispatch(disp.id, 'Run verification tests');
        const steerDeadline = Date.now() + 3_000;
        while (Date.now() < steerDeadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
          await new Promise((r) => setTimeout(r, 25));
        }
        const afterTurn2 = coordinator.getRun(created.run.id);
        const doneMsgs = afterTurn2?.messages.filter((m) => m.kind === 'worker_done') ?? [];
        expect(doneMsgs).toHaveLength(2);
        expect(doneMsgs[0]?.body).toContain('Audit Summary');
        expect(doneMsgs[1]?.body).toContain('All 88 test suites passed');
        // Second turn resets per-turn live tail so prior turn stream does not pollute it.
        expect(afterTurn2?.dispatches[0]?.lastOutputTail).not.toContain('First turn output');
        expect(afterTurn2?.dispatches[0]?.lastOutputTail).toContain('Follow-up complete');
      }
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('watches workspace directory for live filesystem updates while filtering noisy paths', async () => {
    expect(shouldIgnoreWatchPath('node_modules/pkg/index.js')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/objects/ab/1234')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/HEAD')).toBe(false);
    expect(shouldIgnoreWatchPath('src/App.tsx')).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'brain-watch-test-'));
    const hits: string[] = [];
    const watcher = new WorkspaceWatcher((ws) => {
      hits.push(ws);
    }, 60);
    try {
      expect(watcher.watch(dir)).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      writeFileSync(join(dir, 'live-file.ts'), 'export const live = true;\n', 'utf8');
      const deadline = Date.now() + 2_500;
      while (Date.now() < deadline && hits.length === 0) {
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(hits.length).toBeGreaterThanOrEqual(1);
    } finally {
      watcher.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gracefully runs in non-git folders when worktreeMode is new-branch and omits brain-orch boilerplate on single-task chats', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-nongit-'));
    const plainFolder = join(tempDir, 'plain-notes');
    mkdirSync(plainFolder, { recursive: true });
    const cliScript = resolve('scripts/brain-orch-cli.mjs');
    const seenPrompts: string[] = [];
    const seenCwds: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: cliScript,
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenPrompts.push(request.prompt);
        seenCwds.push(request.cwd);
        return Promise.resolve({
          text: 'Worked smoothly inside the plain folder.',
          sessionId: 'sess_plain',
          exitCode: 0,
          stderr: '',
        });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Check plain folder',
        repoPath: plainFolder,
        tasks: [
          {
            id: 'p1',
            title: 'Check plain folder',
            spec: 'List files in plain-notes',
            agentId: 'claude',
            worktreeMode: 'new-branch',
          },
        ],
      });
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((r) => setTimeout(r, 25));
      }
      const done = coordinator.getRun(created.run.id);
      expect(done?.run.status).toBe('completed');
      expect(seenCwds[0]).toBe(resolve(plainFolder));
      expect(seenPrompts[0]).not.toContain('brain-orch done');
      expect(seenPrompts[0]).not.toContain('brain-orch ask');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('passes a Vault native session ID to the first worker dispatch', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-vault-resume-'));
    const seenSessionIds: Array<string | undefined> = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: (request) => {
        seenSessionIds.push(request.sessionId);
        return Promise.resolve({ text: 'Resumed', sessionId: 'sess_external_1', exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Resume Vault session',
        repoPath: tempDir,
        tasks: [{
          id: 'resume',
          title: 'Continue previous work',
          spec: 'Verify the current state',
          agentId: 'gemini',
          resumeSessionId: 'chat_external_42',
        }],
      });
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(seenSessionIds).toEqual(['chat_external_42']);
      expect(coordinator.getRun(created.run.id)?.run.status).toBe('completed');
      expect(coordinator.getRun(created.run.id)?.dispatches[0]?.sessionId).toBe('sess_external_1');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});


describe('Coordinator output coalescing', () => {
  it('coalesces rapid chunks and flushes the exact final tail once', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-coalesce-'));
    const events: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'wt'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      onEvent: (event) => {
        if (event.kind === 'dispatch-output') events.push(event.tail);
      },
      runWorker: (request) => {
        for (let index = 0; index < 500; index += 1) request.onOutput?.(`chunk-${String(index)}\n`);
        return Promise.resolve({ text: 'complete', sessionId: 'sess_coalesce', exitCode: 0, stderr: '' });
      },
    });
    const writes = vi.spyOn(coordinator.db, 'updateDispatchOutputTail');
    try {
      const created = await coordinator.createRun({
        objective: 'Coalesce output',
        tasks: [{ id: 'stream', title: 'Stream', spec: 'Burst', agentId: 'kimi' }],
      });
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(writes.mock.calls.length).toBeLessThanOrEqual(3);
      expect(events.length).toBeLessThanOrEqual(15);
      expect(events.at(-1)).toContain('chunk-499');
      expect(coordinator.getRun(created.run.id)?.dispatches[0]?.lastOutputTail).toContain('chunk-499');
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});


describe('Coordinator concurrency and worktree cleanup', () => {
  it('starts a ready task once and removes its worktree and auxiliary maps', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brain-orch-concurrency-'));
    const repo = join(tempDir, 'repo');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', repo]);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'brain@example.test']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Brain Test']);
    writeFileSync(join(repo, 'file.txt'), 'start\n');
    execFileSync('git', ['-C', repo, 'add', 'file.txt']);
    execFileSync('git', ['-C', repo, 'commit', '-m', 'start']);
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(tempDir, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(tempDir, 'bin'),
      runWorker: () => Promise.resolve({ text: 'done', sessionId: 'sess_concurrent', exitCode: 0, stderr: '' }),
    });
    try {
      const created = await coordinator.createRun({
        objective: 'Serialize starts',
        repoPath: repo,
        tasks: [{ id: 'one', title: 'One', spec: 'Only once', agentId: 'kimi', worktreeMode: 'new-branch' }],
      });
      const pump = coordinator as unknown as { pumpReadyTasks: (runId: string) => Promise<void> };
      await Promise.all([
        pump.pumpReadyTasks(created.run.id),
        pump.pumpReadyTasks(created.run.id),
        pump.pumpReadyTasks(created.run.id),
      ]);
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && coordinator.getRun(created.run.id)?.run.status === 'active') {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
      }
      const final = coordinator.getRun(created.run.id);
      expect(final?.dispatches).toHaveLength(1);
      const internal = coordinator as unknown as {
        tokensByDispatch: Map<string, string>;
        cwdsByDispatch: Map<string, string>;
        recipeByDispatch: Map<string, string>;
      };
      expect(internal.tokensByDispatch.size).toBe(0);
      expect(internal.cwdsByDispatch.size).toBe(0);
      expect(internal.recipeByDispatch.size).toBe(0);
      const worktree = final?.dispatches[0]?.worktreePath;
      expect(worktree).toBeTruthy();
      expect(existsSync(worktree ?? '')).toBe(true);
      expect(coordinator.deleteRun(created.run.id)).toBe(true);
      const deleteDeadline = Date.now() + 3_000;
      while (worktree && existsSync(worktree) && Date.now() < deleteDeadline) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
      }
      expect(existsSync(worktree ?? '')).toBe(false);
    } finally {
      coordinator.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 15_000);
});


describe('OrchestrationDb query plans and retention', () => {
  it('uses the recipient, dispatch, created, and updated indexes', () => {
    const db = new OrchestrationDb(':memory:');
    const sqlite = (db as unknown as { db: DatabaseSync }).db;
    const plan = (sql: string): string =>
      JSON.stringify(sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all());
    try {
      expect(plan('SELECT * FROM messages WHERE to_handle = ? AND read = 0 ORDER BY created_at ASC')).toContain('idx_messages_recipient_unread');
      expect(plan('SELECT * FROM messages WHERE dispatch_id = ? AND kind = ?')).toContain('idx_messages_dispatch_kind');
      expect(plan('SELECT * FROM runs ORDER BY created_at DESC LIMIT 30')).toContain('idx_runs_created');
      expect(plan('SELECT * FROM runs ORDER BY updated_at DESC LIMIT 30')).toContain('idx_runs_updated');
    } finally {
      db.close();
    }
  });
});
