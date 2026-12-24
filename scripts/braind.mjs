#!/usr/bin/env node
// Detached local background daemon (`braind`) for Brain orchestration & automations.
// Zero external dependencies; listens on a user-private 0600 Unix domain socket.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runDueAutomations } from './braind-automations.mjs';

const daemonDir = process.env.BRAIN_DAEMON_DIR || join(homedir(), '.brain');
const orchDbPath = process.env.BRAIN_ORCH_DB || '';
const automationsPath = process.env.BRAIN_AUTOMATIONS_PATH || '';

mkdirSync(daemonDir, { recursive: true });
try {
  chmodSync(daemonDir, 0o700);
} catch {
  // Ignore on filesystems without POSIX permissions.
}

const socketPath = join(daemonDir, 'braind.sock');
const pidPath = join(daemonDir, 'braind.pid');
const tokenPath = join(daemonDir, 'braind.token');
const statusPath = join(daemonDir, 'braind.status.json');

const token = randomBytes(24).toString('hex');
const startedAt = Date.now();

if (existsSync(socketPath)) {
  rmSync(socketPath, { force: true });
}
writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
writeFileSync(pidPath, `${String(process.pid)}\n`, { mode: 0o600 });

function readRunsSummary() {
  if (!orchDbPath || !existsSync(orchDbPath)) return [];
  try {
    const db = new DatabaseSync(orchDbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000;');
      return db
        .prepare('SELECT id, objective, repo_path, status, created_at, updated_at FROM runs ORDER BY updated_at DESC LIMIT 30')
        .all();
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

function readRunCount() {
  if (!orchDbPath || !existsSync(orchDbPath)) return 0;
  try {
    const db = new DatabaseSync(orchDbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000;');
      return db.prepare('SELECT COUNT(*) AS cnt FROM runs').get()?.cnt ?? 0;
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
}

let automationsCache = { mtimeMs: -1, value: [] };
function readAutomations() {
  if (!automationsPath || !existsSync(automationsPath)) return [];
  try {
    const mtimeMs = statSync(automationsPath).mtimeMs;
    if (automationsCache.mtimeMs === mtimeMs) return automationsCache.value;
    const parsed = JSON.parse(readFileSync(automationsPath, 'utf8'));
    const value = Array.isArray(parsed) ? parsed : [];
    automationsCache = { mtimeMs, value };
    return value;
  } catch {
    return [];
  }
}

function writeStatusHeartbeat() {
  const runsCount = readRunCount();
  const automations = readAutomations();
  try {
    const temporary = `${statusPath}.${String(process.pid)}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({
        pid: process.pid,
        startedAt,
        runsCount,
        automationsCount: automations.length,
        updatedAt: Date.now(),
      }),
      { mode: 0o600 },
    );
    renameSync(temporary, statusPath);
  } catch {
    // ignore
  }
}

function cleanup() {
  for (const target of [socketPath, pidPath, statusPath, tokenPath]) {
    try {
      rmSync(target, { force: true });
    } catch {
      // ignore
    }
  }
}

const sockets = new Set();

function shutdown(exitCode) {
  clearInterval(heartbeat);
  clearInterval(automationTicker);
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  cleanup();
  server.close(() => process.exit(exitCode));
  setTimeout(() => process.exit(exitCode), 1_000).unref();
}

const server = net.createServer((socket) => {
  sockets.add(socket);
  socket.once('close', () => {
    sockets.delete(socket);
  });
  socket.setTimeout(30_000, () => {
    socket.destroy();
  });
  socket.setEncoding('utf8');
  let buf = '';
  socket.on('error', () => {
    socket.destroy();
  });
  socket.on('data', (chunk) => {
    if (buf.length + chunk.length > 65_536) {
      socket.end(`${JSON.stringify({ ok: false, error: 'payload_too_large' })}\n`);
      socket.destroy();
      return;
    }
    buf += chunk;
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) handleLine(socket, line);
      nl = buf.indexOf('\n');
    }
  });
});

function handleLine(socket, line) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    socket.write(`${JSON.stringify({ ok: false, error: 'malformed_json' })}\n`);
    return;
  }
  if (!req || typeof req !== 'object' || req.token !== token) {
    socket.write(`${JSON.stringify({ ok: false, error: 'unauthorized' })}\n`);
    return;
  }
  const method = String(req.method || '');
  if (method === 'ping') {
    socket.write(`${JSON.stringify({ ok: true, result: { pid: process.pid, startedAt, uptimeMs: Date.now() - startedAt } })}\n`);
    return;
  }
  if (method === 'status') {
    const runsCount = readRunCount();
    const automations = readAutomations();
    socket.write(
      `${JSON.stringify({
        ok: true,
        result: {
          pid: process.pid,
          startedAt,
          uptimeMs: Date.now() - startedAt,
          runsCount,
          automationsCount: automations.length,
        },
      })}\n`,
    );
    return;
  }
  if (method === 'listRuns') {
    socket.write(`${JSON.stringify({ ok: true, result: { runs: readRunsSummary() } })}\n`);
    return;
  }
  if (method === 'listAutomations') {
    socket.write(`${JSON.stringify({ ok: true, result: { automations: readAutomations() } })}\n`);
    return;
  }
  if (method === 'shutdown') {
    socket.write(`${JSON.stringify({ ok: true, result: { shuttingDown: true } })}\n`, () => {
      shutdown(0);
    });
    return;
  }
  socket.write(`${JSON.stringify({ ok: false, error: `unknown_method:${method}` })}\n`);
}

const heartbeat = setInterval(writeStatusHeartbeat, 15_000);
heartbeat.unref();
let automationTickRunning = false;
const runAutomationTick = async () => {
  if (automationTickRunning) return;
  automationTickRunning = true;
  try {
    await runDueAutomations({ orchDbPath, automationsPath });
  } catch {
    // The next scheduled minute retries with the same per-minute dedupe lock.
  } finally {
    automationTickRunning = false;
  }
};
void runAutomationTick();
const automationTicker = setInterval(runAutomationTick, 60_000);
automationTicker.unref();

server.maxConnections = 64;
server.on('error', () => {
  shutdown(1);
});
server.listen(socketPath, () => {
  try {
    chmodSync(socketPath, 0o600);
  } catch {
    // ignore
  }
  writeStatusHeartbeat();
});

process.on('SIGTERM', () => {
  shutdown(0);
});
process.on('SIGINT', () => {
  shutdown(0);
});
