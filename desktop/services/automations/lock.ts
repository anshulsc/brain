import { DatabaseSync } from 'node:sqlite';

const LOCK_SCHEMA = 'CREATE TABLE IF NOT EXISTS daemon_locks (automation_id TEXT NOT NULL, minute_key TEXT NOT NULL, owner TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (automation_id, minute_key))';

export function claimAutomationMinute(db: DatabaseSync, automationId: string, minuteKey: string, owner: string): boolean {
  db.exec(LOCK_SCHEMA);
  return db.prepare('INSERT OR IGNORE INTO daemon_locks (automation_id, minute_key, owner, created_at) VALUES (?, ?, ?, ?)').run(automationId, minuteKey, owner, Date.now()).changes === 1;
}

export function claimAutomationMinuteAtPath(dbPath: string, automationId: string, minuteKey: string, owner: string): boolean {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    return claimAutomationMinute(db, automationId, minuteKey, owner);
  } finally {
    db.close();
  }
}
