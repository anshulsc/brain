import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OrchestrationCoordinator } from './coordinator.js';
import { OrchestrationDb } from './db.js';
import {
  compileSpecToRunInput,
  createWorkspaceSpec,
  readWorkspaceSpec,
  writeSpecArtifact,
} from './specs.js';

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for coordinator state.');
    await new Promise((resolveWait) => setTimeout(resolveWait, 15));
  }
}

function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

describe('FEAT-11 durable cost and budget integration', () => {
  it('persists run budgets and deduplicated per-turn SQL ledger rollups across reopen', () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-cost-db-'));
    const dbPath = join(root, 'orchestration.sqlite');
    const occurredAt = new Date(2026, 10, 29, 12).getTime();
    const db = new OrchestrationDb(dbPath);
    let runId: string;
    try {
      const detail = db.createRun({
        objective: 'Ledger persistence',
        repoPath: '/workspace/ledger',
        budgetUsd: 2,
        tasks: [{ id: 'usage', title: 'Usage', spec: 'Record usage', agentId: 'kimi' }],
      });
      runId = detail.run.id;
      const dispatch = db.createDispatch({
        taskId: 'usage',
        runId,
        agentId: 'kimi',
        token: 'token',
        worktreePath: null,
        branchName: null,
      });
      const usage = {
        dispatchId: dispatch.id,
        model: 'kimi-test',
        agentId: 'kimi' as const,
        inputTokens: 1_000,
        cachedTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: 0.75,
        occurredAt,
      };
      expect(db.recordDispatchUsage({ ...usage, turnIndex: 0 })).toBe(true);
      expect(db.recordDispatchUsage({ ...usage, turnIndex: 0 })).toBe(false);
      expect(db.recordDispatchUsage({ ...usage, turnIndex: 1, estimatedCostUsd: 0.85 })).toBe(true);
      expect(db.getRunCostTotals(runId).estimatedCostUsd).toBeCloseTo(1.6, 10);
      expect(db.getWorkspaceCostTotals('/workspace/ledger').inputTokens).toBe(2_000);
      expect(db.getDailyCostTotals(localDayKey(occurredAt)).outputTokens).toBe(100);
      const analytics = db.getCostAnalytics({ runId });
      expect(analytics.budgetUsd).toBe(2);
      expect(analytics.models).toHaveLength(1);
      expect(analytics.models[0]).toMatchObject({ model: 'kimi-test', estimatedCostUsd: 1.6 });
      expect(analytics.daily[0]?.day).toBe(localDayKey(occurredAt));
      expect(analytics.unpricedDispatches).toBe(0);
    } finally {
      db.close();
    }

    const reopened = new OrchestrationDb(dbPath);
    try {
      expect(reopened.getRun(runId)?.budgetUsd).toBe(2);
      expect(reopened.getRunCostTotals(runId).estimatedCostUsd).toBeCloseTo(1.6, 10);
      expect(reopened.setRunBudget(runId, null)).toBe(true);
      expect(reopened.getCostAnalytics({ runId }).budgetUsd).toBeNull();
    } finally {
      reopened.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('warns at 80%, gates the following turn at 100%, and resumes after budget approval', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-budget-coordinator-'));
    const pricingPath = join(root, 'pricing.json');
    writeFileSync(pricingPath, JSON.stringify({
      models: {
        'test-priced': {
          inputPerMillionUsd: 1,
          cachedInputPerMillionUsd: 0,
          outputPerMillionUsd: 0,
        },
      },
    }));
    const prompts: string[] = [];
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(root, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(root, 'bin'),
      pricingPath,
      runWorker: (request) => {
        prompts.push(request.prompt);
        const turn = prompts.length;
        coordinator.socketServer.handleRawRequest(JSON.stringify({
          method: 'done',
          dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
          token: request.env?.BRAIN_ORCH_TOKEN ?? '',
          params: { outcome: 'succeeded', summary: `Turn ${String(turn)} complete`, evidence: '' },
        }));
        return Promise.resolve({
          text: `Turn ${String(turn)} complete`,
          sessionId: 'budget-session',
          exitCode: 0,
          stderr: '',
          usage: {
            inputTokens: turn === 1 ? 800_000 : turn === 2 ? 300_000 : 0,
            cachedTokens: 0,
            outputTokens: 0,
          },
        });
      },
    });
    let dispatchId: string;
    try {
      const created = await coordinator.createRun({
        objective: 'Exercise budget thresholds',
        repoPath: root,
        budgetUsd: 1,
        tasks: [{
          id: 'budget',
          title: 'Budget',
          spec: 'Spend through the guardrails',
          agentId: 'kimi',
          model: 'test-priced',
        }],
      });
      dispatchId = created.dispatches[0]?.id ?? '';
      expect(dispatchId).not.toBe('');
      await waitFor(() => coordinator.getRun(created.run.id)?.run.status === 'completed');
      expect(coordinator.db.getRunCostTotals(created.run.id).estimatedCostUsd).toBeCloseTo(0.8, 10);
      expect(coordinator.getRun(created.run.id)?.messages.some(
        (message) => message.subject === 'Run budget warning',
      )).toBe(true);

      coordinator.steerDispatch(dispatchId, '_second turn');
      await waitFor(() => prompts.length === 2 && coordinator.getRun(created.run.id)?.run.status === 'completed');
      expect(coordinator.db.getRunCostTotals(created.run.id).estimatedCostUsd).toBeCloseTo(1.1, 10);

      coordinator.steerDispatch(dispatchId, 'third turn must be gated');
      await waitFor(() => (coordinator.getRun(created.run.id)?.gates.filter(
        (gate) => gate.status === 'pending' && gate.question.startsWith('Run budget exhausted:'),
      ).length ?? 0) === 1);
      expect(prompts).toHaveLength(2);
      const gate = coordinator.getRun(created.run.id)?.gates.find(
        (candidate) => candidate.status === 'pending' && candidate.question.startsWith('Run budget exhausted:'),
      );
      expect(gate?.options).toEqual(['Extend budget', 'Stop run']);
      if (!gate) throw new Error('Budget gate was not created.');

      coordinator.resolveGate(gate.id, true, '2');
      await waitFor(() => prompts.length === 3 && coordinator.getRun(created.run.id)?.run.status === 'completed');
      expect(coordinator.getRun(created.run.id)?.run.budgetUsd).toBe(2);
      expect(coordinator.db.getRunCostTotals(created.run.id).estimatedCostUsd).toBeCloseTo(1.1, 10);
    } finally {
      coordinator.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('FEAT-07 coordinator spec integration', () => {
  it('marks the compiled task checkbox complete after a successful run', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brain-spec-coordinator-'));
    createWorkspaceSpec(root, { slug: 'sync-spec', title: 'Sync Spec' });
    writeSpecArtifact(
      root,
      'sync-spec',
      'tasks',
      '# Tasks — Sync Spec\n\n- [ ] [T1] Complete integration (deps: none) [agent: kimi] — files: desktop/\n',
    );
    const input = compileSpecToRunInput(root, 'sync-spec', { defaultWorktreeMode: 'current' });
    const coordinator = new OrchestrationCoordinator({
      dbPath: ':memory:',
      worktreesRoot: join(root, 'worktrees'),
      cliScriptPath: resolve('scripts/brain-orch-cli.mjs'),
      shimDir: join(root, 'bin'),
      runWorker: (request) => {
        coordinator.socketServer.handleRawRequest(JSON.stringify({
          method: 'done',
          dispatchId: request.env?.BRAIN_DISPATCH_ID ?? '',
          token: request.env?.BRAIN_ORCH_TOKEN ?? '',
          params: { outcome: 'succeeded', summary: 'Spec task complete', evidence: '' },
        }));
        return Promise.resolve({ text: 'Spec task complete', sessionId: 'spec-session', exitCode: 0, stderr: '' });
      },
    });
    try {
      const created = await coordinator.createRun(input);
      await waitFor(() => coordinator.getRun(created.run.id)?.run.status === 'completed');
      await waitFor(() => readWorkspaceSpec(root, 'sync-spec')?.taskStats.completed === 1);
      expect(readWorkspaceSpec(root, 'sync-spec')?.parsedTasks[0]?.completed).toBe(true);
      expect(readFileSync(join(root, '.brain', 'specs', 'sync-spec', 'tasks.md'), 'utf8')).toContain(
        '- [x] [T1] Complete integration',
      );
    } finally {
      coordinator.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
