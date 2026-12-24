import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MINUTE_MS = 60_000;

function matchesField(raw, value, min, max) {
  return raw.split(',').some((part) => {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step < 1) return false;
    if (range === '*') return (value - min) % step === 0;
    const [startRaw, endRaw] = range.split('-');
    const start = Number(startRaw);
    const end = endRaw === undefined ? start : Number(endRaw);
    return Number.isInteger(start) && Number.isInteger(end) && value >= start && value <= end && start >= min && end <= max && (value - start) % step === 0;
  });
}

export function cronMatches(expression, date) {
  const aliases = { '@hourly': '0 * * * *', '@daily': '0 9 * * *', '@weekdays': '30 8 * * 1-5', '@weekly': '0 9 * * 1' };
  const normalized = aliases[expression.trim().toLowerCase()] ?? expression.trim();
  const fields = normalized.split(/\s+/);
  if (fields.length !== 5) return false;
  const values = [date.getMinutes(), date.getHours(), date.getDate(), date.getMonth() + 1, date.getDay()];
  const limits = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  return fields.every((field, index) => matchesField(field, values[index], limits[index][0], limits[index][1]));
}

export function claimAutomationMinute(db, automationId, minuteKey, owner) {
  db.exec('CREATE TABLE IF NOT EXISTS daemon_locks (automation_id TEXT NOT NULL, minute_key TEXT NOT NULL, owner TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (automation_id, minute_key))');
  const result = db.prepare('INSERT OR IGNORE INTO daemon_locks (automation_id, minute_key, owner, created_at) VALUES (?, ?, ?, ?)').run(automationId, minuteKey, owner, Date.now());
  return result.changes === 1;
}

function agentCommand(item, prompt) {
  const model = item.model ? [item.agentId === 'gemini' || item.agentId === 'codex' ? '-m' : '--model', item.model] : [];
  const permission = item.permissionMode ?? 'workspace-write';
  if (item.agentId === 'codex') {
    const access = permission === 'read-only' ? ['--sandbox', 'read-only'] : permission === 'full-access' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', 'workspace-write'];
    return { executable: 'codex', args: ['exec', '--json', ...access, ...model, prompt] };
  }
  if (item.agentId === 'kimi') return { executable: 'kimi', args: ['--prompt', prompt, '--output-format', 'stream-json', ...model] };
  if (item.agentId === 'gemini') return { executable: 'gemini', args: ['-p', prompt, '--output-format', 'stream-json', ...model, ...(permission === 'read-only' ? ['--approval-mode', 'plan'] : permission === 'full-access' ? ['--yolo'] : ['--approval-mode', 'auto_edit'])] };
  if (item.agentId === 'antigravity') return { executable: 'agy', args: ['-p', prompt, '--output-format', 'stream-json', ...model, '--mode', permission === 'read-only' ? 'plan' : permission === 'full-access' ? 'auto' : 'accept-edits'] };
  if (item.agentId === 'opencode') return { executable: 'opencode', args: ['run', '--format', 'json', ...model, prompt] };
  return { executable: 'claude', args: ['-p', prompt, '--output-format', 'stream-json', '--verbose', ...model, ...(permission === 'read-only' ? ['--permission-mode', 'plan'] : permission === 'full-access' ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'acceptEdits'])] };
}

function summarizeOutput(raw) {
  const summaries = [];
  let sessionId = null;
  for (const line of raw.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const value = JSON.parse(line);
      sessionId ??= value.session_id ?? value.conversation_id ?? value.thread_id ?? null;
      if (typeof value.result === 'string') summaries.push(value.result);
      else if (typeof value.response === 'string') summaries.push(value.response);
      else if (value.type === 'item.completed' && value.item?.type === 'agent_message') summaries.push(value.item.text);
      else if ((value.role === 'assistant' || value.type === 'assistant') && typeof value.content === 'string') summaries.push(value.content);
      else if (typeof value.message?.content === 'string') summaries.push(value.message.content);
      else if (Array.isArray(value.message?.content)) summaries.push(...value.message.content.filter((part) => typeof part.text === 'string').map((part) => part.text));
    } catch {
      // Ignore non-JSON output when forming a summary.
    }
  }
  return { sessionId, summary: summaries.join('\n').trim() || raw.trim().slice(-4_000) };
}

function persistAutomationStart(path, item, runId) {
  if (!path || !existsSync(path)) return;
  const records = JSON.parse(readFileSync(path, 'utf8'));
  const current = Array.isArray(records) ? records.find((entry) => entry.id === item.id) : null;
  if (!current) return;
  current.lastRunId = runId;
  current.lastRunAt = Date.now();
  current.lastStatus = 'running';
  current.reviewedAt = null;
  current.updatedAt = Date.now();
  const temporary = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, JSON.stringify(records, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
  Object.assign(item, current);
}

function persistAutomationResult(path, item, runId, status, summary) {
  if (!path || !existsSync(path)) return;
  const records = JSON.parse(readFileSync(path, 'utf8'));
  const current = Array.isArray(records) ? records.find((entry) => entry.id === item.id && entry.lastRunId === runId) : null;
  if (current) {
    current.lastStatus = status;
    current.reviewedAt = null;
    current.updatedAt = Date.now();
    const temporary = `${path}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, JSON.stringify(records, null, 2), { mode: 0o600 });
    renameSync(temporary, path);
  }
  if (item.memoryPath) {
    mkdirSync(dirname(item.memoryPath), { recursive: true });
    appendFileSync(item.memoryPath, `\n\n## ${new Date().toISOString()} · ${runId}\n- Status: ${status}\n- Summary: ${summary}\n`, 'utf8');
  }
}

async function runDirectAutomation(db, paths, item, owner) {
  const now = Date.now();
  const runId = `run_${randomUUID().slice(0, 12)}`;
  const taskId = `${runId}_t1`;
  const dispatchId = `disp_${randomUUID().slice(0, 12)}`;
  persistAutomationStart(paths.automationsPath, item, runId);
  const soul = item.soulPath && existsSync(item.soulPath) ? readFileSync(item.soulPath, 'utf8').slice(0, 3_500) : '';
  const memory = item.memoryPath && existsSync(item.memoryPath) ? readFileSync(item.memoryPath, 'utf8').slice(-3_500) : '';
  const prompt = [soul && `## Bot Persona\n${soul}`, memory && `## Prior Memory\n${memory}`, `## Scheduled Task\n${item.prompt}`].filter(Boolean).join('\n\n');
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO runs (id, objective, repo_path, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(runId, `[Auto] ${item.name}`, item.workspacePath ?? null, 'active', now, now);
    db.prepare("INSERT INTO tasks (id, run_id, title, spec, deps_json, agent_id, model, effort, permission_mode, worktree_mode, status, created_at, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?, 'default', ?, 'current', 'dispatched', ?, ?)").run(taskId, runId, item.name, prompt, item.agentId, item.model ?? null, item.permissionMode ?? 'workspace-write', now, now);
    db.prepare("INSERT INTO dispatches (id, task_id, run_id, agent_id, token_hash, pid, worktree_path, branch_name, status, last_output_tail, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, 'starting', '', ?, ?)").run(dispatchId, taskId, runId, item.agentId, randomUUID(), item.workspacePath ?? process.cwd(), now, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const command = agentCommand(item, prompt);
  let raw = '';
  let exitCode = 1;
  let launchError = '';
  try {
    const child = spawn(command.executable, command.args, {
      cwd: item.workspacePath || process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    if (child.pid) db.prepare("UPDATE dispatches SET pid = ?, status = 'running', updated_at = ? WHERE id = ?").run(child.pid, Date.now(), dispatchId);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const append = (chunk) => { raw = `${raw}${chunk}`.slice(-120_000); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    exitCode = await new Promise((resolve) => {
      child.once('error', (error) => { launchError = error.message; resolve(1); });
      child.once('close', (code) => { resolve(code ?? 1); });
      const timer = setTimeout(() => {
        launchError = 'Automation timed out after 15 minutes.';
        try { process.kill(-child.pid); } catch { child.kill(); }
      }, 15 * MINUTE_MS);
      timer.unref();
      child.once('close', () => { clearTimeout(timer); });
    });
  } catch (error) {
    launchError = error instanceof Error ? error.message : String(error);
  }

  const settledAt = Date.now();
  const outcome = exitCode === 0 ? 'succeeded' : 'failed';
  const { sessionId, summary } = summarizeOutput(launchError ? `${launchError}\n${raw}` : raw);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE tasks SET status = ?, outcome = ?, summary = ?, updated_at = ? WHERE id = ?').run(outcome === 'succeeded' ? 'completed' : 'failed', outcome, summary, settledAt, taskId);
    db.prepare('UPDATE dispatches SET status = ?, session_id = ?, last_output_tail = ?, updated_at = ? WHERE id = ?').run(outcome === 'succeeded' ? 'settled' : 'failed', sessionId, raw.slice(-120_000), settledAt, dispatchId);
    db.prepare('UPDATE runs SET status = ?, updated_at = ? WHERE id = ?').run(outcome === 'succeeded' ? 'completed' : 'failed', settledAt, runId);
    db.prepare("INSERT INTO messages (id, run_id, dispatch_id, from_handle, to_handle, kind, subject, body, read, created_at) VALUES (?, ?, ?, 'worker', 'coordinator', 'worker_done', 'Background automation', ?, 0, ?)").run(`msg_${randomUUID().slice(0, 12)}`, runId, dispatchId, summary, settledAt);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  persistAutomationResult(paths.automationsPath, item, runId, outcome, summary);
  return { runId, outcome };
}

export async function runDueAutomations(paths, now = new Date(), owner = `braind:${String(process.pid)}`) {
  if (!paths.orchDbPath || !paths.automationsPath || !existsSync(paths.automationsPath)) return [];
  const automations = JSON.parse(readFileSync(paths.automationsPath, 'utf8'));
  if (!Array.isArray(automations)) return [];
  mkdirSync(dirname(paths.orchDbPath), { recursive: true });
  const db = new DatabaseSync(paths.orchDbPath);
  const minuteKey = Math.floor(now.getTime() / MINUTE_MS).toString();
  const results = [];
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; PRAGMA synchronous = NORMAL;');
    for (const item of automations) {
      if (!item.enabled || !cronMatches(item.cron, now) || !claimAutomationMinute(db, item.id, minuteKey, owner)) continue;
      try {
        results.push(await runDirectAutomation(db, paths, item, owner));
      } catch (error) {
        const summary = error instanceof Error ? error.message : String(error);
        const runId = item.lastRunId ?? `error_${randomUUID().slice(0, 12)}`;
        persistAutomationResult(paths, item, runId, 'failed', summary);
        results.push({ runId, outcome: 'failed', error: summary });
      }
    }
  } finally {
    db.close();
  }
  return results;
}
