import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrchCreateRunInput, OrchRunDetail } from '../../../shared/ipc/orchestration.js';
import {
  AutomationScheduler,
  computeNextCronRun,
  matchesCronDate,
  parseCronExpression,
} from './scheduler.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function fakeRunDetail(id: string, objective: string): OrchRunDetail {
  const now = Date.now();
  return {
    run: { id, objective, repoPath: null, status: 'active', createdAt: now, updatedAt: now },
    tasks: [],
    dispatches: [],
    messages: [],
    gates: [],
    checkpoints: [],
    queuedPrompts: [],
    convergence: 'active',
  };
}

describe('Scheduled Automations & Markdown Bots (Wave 4 #16)', () => {
  it('parses cron expressions, aliases, and computes next scheduled timestamp', () => {
    const weekdays = parseCronExpression('@weekdays');
    // 2026-11-27 is a Friday
    expect(matchesCronDate(weekdays, new Date(2026, 10, 27, 8, 30, 0))).toBe(true);
    expect(matchesCronDate(weekdays, new Date(2026, 10, 28, 8, 30, 0))).toBe(false); // Saturday

    const every15 = parseCronExpression('*/15 9-11 * * 0,7');
    expect(every15.daysOfWeek.has(0)).toBe(true);
    expect(every15.minutes.has(0)).toBe(true);
    expect(every15.minutes.has(45)).toBe(true);

    const next = computeNextCronRun('0 9 * * *', new Date(2026, 10, 27, 8, 15, 0).getTime());
    expect(next).toBe(new Date(2026, 10, 27, 9, 0, 0).getTime());

    expect(() => parseCronExpression('invalid cron')).toThrow();
  });

  it('scaffolds SOUL.md and MEMORY.md, injects them on runNow, and deduplicates ticks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-auto-'));
    tempDirs.push(dir);
    const workspaceDir = join(dir, 'repo');

    const launched: OrchCreateRunInput[] = [];
    const launchRun = vi.fn((input: OrchCreateRunInput) => {
      launched.push(input);
      return fakeRunDetail(`run_${String(launched.length)}`, input.objective);
    });

    const scheduler = new AutomationScheduler({
      storePath: join(dir, 'automations.json'),
      defaultBotsRoot: join(dir, 'bots'),
      launchRun,
    });

    const saved = scheduler.save({
      name: 'Morning Health Sweep',
      cron: '30 8 * * 1-5',
      enabled: true,
      workspacePath: workspaceDir,
      agentId: 'claude',
      permissionMode: 'read-only',
      prompt: 'Check test health and report open TODOs.',
    });

    expect(existsSync(saved.soulPath)).toBe(true);
    expect(existsSync(saved.memoryPath)).toBe(true);
    expect(readFileSync(saved.soulPath, 'utf8')).toContain('Morning Health Sweep — SOUL');

    // Trigger via matching Friday 08:30 tick; second call in same minute must dedupe.
    const fridayMorning = new Date(2026, 10, 27, 8, 30, 12);
    expect(await scheduler.tick(fridayMorning)).toEqual([saved.id]);
    expect(await scheduler.tick(new Date(2026, 10, 27, 8, 30, 45))).toEqual([]);
    expect(launchRun).toHaveBeenCalledTimes(1);
    expect(launched[0]?.tasks[0]?.spec).toContain('## Bot Persona (SOUL.md)');
    expect(launched[0]?.tasks[0]?.spec).toContain('## Prior Memory (MEMORY.md)');

    const memAfter = readFileSync(saved.memoryPath, 'utf8');
    expect(memAfter).toContain('run_1');

    // Persistence survives reload.
    const reloaded = new AutomationScheduler({
      storePath: join(dir, 'automations.json'),
      defaultBotsRoot: join(dir, 'bots'),
      launchRun,
    });
    expect(reloaded.list()).toHaveLength(1);
    expect(reloaded.list()[0]?.lastRunId).toBe('run_1');
    expect(reloaded.delete(saved.id)).toBe(true);
    expect(reloaded.list()).toHaveLength(0);
  });
});
