#!/usr/bin/env node
// Standalone zero-dependency CLI shim invoked by Brain orchestration workers
// to communicate with Brain's local Unix-socket orchestration server.
import net from 'node:net';

const socketPath = process.env.BRAIN_ORCH_SOCKET;
const token = process.env.BRAIN_ORCH_TOKEN;
const dispatchId = process.env.BRAIN_DISPATCH_ID;

if (!socketPath || !token || !dispatchId) {
  process.stderr.write('Missing BRAIN_ORCH_SOCKET, BRAIN_ORCH_TOKEN, or BRAIN_DISPATCH_ID.\n');
  process.exit(1);
}

const args = process.argv.slice(2);
const command = args[0];

function flag(name) {
  const idx = args.indexOf(`--${name}`);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

let params = {};
if (command === 'done') {
  params = {
    outcome: flag('outcome') === 'failed' ? 'failed' : 'succeeded',
    summary: flag('summary') ?? '',
    evidence: flag('evidence') ?? '',
  };
} else if (command === 'ask') {
  params = {
    subject: flag('subject') ?? 'Worker question',
    body: flag('body') ?? '',
  };
} else if (command === 'gate') {
  const rawOptions = flag('options');
  params = {
    question: flag('question') ?? '',
    ...(rawOptions ? { options: rawOptions.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
  };
} else if (command === 'check') {
  params = {};
} else if (command === 'browser') {
  const op = args[1] === 'eval' ? 'eval' : 'screenshot';
  params = {
    op,
    ...(op === 'eval' ? { expr: flag('expr') ?? 'document.title' } : {}),
  };
} else {
  process.stderr.write('Usage: brain-orch <done|ask|gate|check|browser> [flags]\n');
  process.exit(1);
}

const client = net.createConnection(socketPath);
client.setTimeout(15_000, () => {
  process.stderr.write('Orchestration socket timed out.\n');
  client.destroy();
  process.exit(1);
});
let buffer = '';
let responded = false;

client.on('connect', () => {
  client.write(`${JSON.stringify({ method: command, dispatchId, token, params })}\n`);
});

client.setEncoding('utf8');
client.on('data', (chunk) => {
  buffer += chunk;
  if (buffer.length > 1_048_576) {
    process.stderr.write('Orchestration response exceeded 1 MB.\n');
    client.destroy();
    process.exit(1);
  }
  const nl = buffer.indexOf('\n');
  if (nl === -1) return;
  const line = buffer.slice(0, nl);
  client.end();
  try {
    const response = JSON.parse(line);
    responded = true;
    process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
    process.exit(response.ok ? 0 : 1);
  } catch {
    process.stderr.write(`Invalid response: ${line}\n`);
    process.exit(1);
  }
});

client.on('error', (error) => {
  process.stderr.write(`Orchestration socket error: ${error.message}\n`);
  process.exit(1);
});

client.on('end', () => {
  if (!responded) process.exit(1);
});
client.on('close', () => {
  if (!responded) process.exit(1);
});
