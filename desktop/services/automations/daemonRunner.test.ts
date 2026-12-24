import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

interface DaemonAutomationModule {
  claimAutomationMinute: (db: DatabaseSync, automationId: string, minuteKey: string, owner: string) => boolean;
  cronMatches: (expression: string, date: Date) => boolean;
  runDueAutomations: (
    paths: { orchDbPath: string; automationsPath: string },
    now?: Date,
    owner?: string,
  ) => Promise<Array<{ runId: string; outcome: string; error?: string }>>;
}

const daemonModulePath = '../../../scripts/braind-automations.mjs';
const { claimAutomationMinute, cronMatches, runDueAutomations } =
  await import(/* @vite-ignore */ daemonModulePath) as DaemonAutomationModule;

describe('braind automation runner', () => {
  it('deduplicates GUI and daemon claims per automation and minute', () => {
    const db = new DatabaseSync(':memory:');
    try {
      expect(claimAutomationMinute(db, 'auto_1', '100', 'gui')).toBe(true);
      expect(claimAutomationMinute(db, 'auto_1', '100', 'daemon')).toBe(false);
      expect(claimAutomationMinute(db, 'auto_2', '100', 'daemon')).toBe(true);
      expect(claimAutomationMinute(db, 'auto_1', '101', 'daemon')).toBe(true);
    } finally {
      db.close();
    }
    expect(cronMatches('30 8 * * 1-5', new Date(2026, 10, 27, 8, 30))).toBe(true);
    expect(cronMatches('@daily', new Date(2026, 10, 27, 8, 30))).toBe(false);
  });

  it('writes settled orchestration rows and real output while suppressing a duplicate tick', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'braind-runner-'));
    const dbPath = join(dir, 'orchestration.sqlite');
    const automationsPath = join(dir, 'automations.json');
    const memoryPath = join(dir, 'MEMORY.md');
    const script = join(dir, 'claude');
    writeFileSync(script, '#!/usr/bin/env node\nconsole.log(JSON.stringify({ type: "result", session_id: "daemon_session", result: "Daemon completed real work" }));\n');
    chmodSync(script, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${dir}:${oldPath ?? ''}`;
    const automation = {
      id: 'auto_daemon', name: 'Daemon check', cron: '@daily', enabled: true,
      workspacePath: dir, agentId: 'claude', model: null, permissionMode: 'read-only',
      prompt: 'Check the unattended runner', memoryPath,
      lastRunId: null, lastStatus: 'idle', reviewedAt: null,
    };
    writeFileSync(automationsPath, JSON.stringify([automation]));
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, objective TEXT NOT NULL, repo_path TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL, deps_json TEXT NOT NULL, agent_id TEXT NOT NULL, model TEXT, effort TEXT NOT NULL, permission_mode TEXT NOT NULL, worktree_mode TEXT NOT NULL, status TEXT NOT NULL, outcome TEXT, summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE dispatches (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, run_id TEXT NOT NULL, agent_id TEXT NOT NULL, token_hash TEXT NOT NULL, pid INTEGER, session_id TEXT, worktree_path TEXT, branch_name TEXT, status TEXT NOT NULL, last_output_tail TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE messages (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, dispatch_id TEXT, from_handle TEXT NOT NULL, to_handle TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, read INTEGER NOT NULL, created_at INTEGER NOT NULL);
    `);
    db.close();
    try {
      const now = new Date(2026, 10, 28, 9, 0);
      const first = await runDueAutomations({ orchDbPath: dbPath, automationsPath }, now, 'test');
      const second = await runDueAutomations({ orchDbPath: dbPath, automationsPath }, now, 'test');
      expect(first).toHaveLength(1);
      expect(first[0]?.outcome).toBe('succeeded');
      expect(second).toEqual([]);
      const check = new DatabaseSync(dbPath, { readOnly: true });
      const task = check.prepare('SELECT status, summary FROM tasks').get() as { status: string; summary: string } | undefined;
      const dispatch = check.prepare('SELECT status, session_id FROM dispatches').get() as { status: string; session_id: string } | undefined;
      expect(task).toMatchObject({ status: 'completed', summary: 'Daemon completed real work' });
      expect(dispatch).toMatchObject({ status: 'settled', session_id: 'daemon_session' });
      const runCount = check.prepare('SELECT COUNT(*) AS count FROM runs').get() as { count: number } | undefined;
      const message = check.prepare('SELECT body FROM messages').get() as { body: string } | undefined;
      expect(runCount?.count).toBe(1);
      expect(message?.body).toBe('Daemon completed real work');
      check.close();
      expect(readFileSync(memoryPath, 'utf8')).toContain('Daemon completed real work');
      const stored = JSON.parse(readFileSync(automationsPath, 'utf8')) as Array<{ lastStatus: string }>;
      expect(stored[0]?.lastStatus).toBe('succeeded');
    } finally {
      process.env.PATH = oldPath;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
