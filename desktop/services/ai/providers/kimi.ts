import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AiChatRequest, AiChatResponse, AiToolCall } from '../../../../shared/ipc/ai.js';
import { killProcessTree } from '../cli/process.js';

export const KIMI_MODEL = 'kimi-code';
const TIMEOUT_MS = 180_000;
const OUTPUT_LIMIT = 4_000_000;

const AGENT = `---
name: brain-chat
description: Brain assistant model with no local tool access
tools: []
subagents: []
---
You are the model behind Brain's assistant. Every prompt is a JSON object with system, tools and input fields. Follow system and use only the tools declared in tools.

Return exactly one JSON object, without a Markdown fence or any surrounding text:
{"text":"the visible reply","calls":[{"name":"a declared tool","input":{}}]}

text is always a string and calls is always an array. Use calls when Brain should run a tool; never invent tool results or claim you ran one yourself. Use [] when no tool is needed, and an empty text string when a turn contains only tool calls. Tool results arrive in later input fields. Do not give yourself filesystem, shell, sub-agent or other capabilities.
`;

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Kimi returned an invalid reply.');
  }
  return value as Record<string, unknown>;
}

function sessionId(history: unknown[]): string | null {
  if (history.length === 0) return null;
  if (history.length !== 1) throw new Error('Kimi conversation state is invalid.');
  const id = object(history[0]).sessionId;
  if (typeof id !== 'string' || !/^session_[\w-]{1,128}$/.test(id)) {
    throw new Error('Kimi conversation state is invalid.');
  }
  return id;
}

export function kimiArguments(request: AiChatRequest, agentFile: string): string[] {
  const session = sessionId(request.history);
  const prompt = JSON.stringify({ system: request.system, tools: request.tools, input: request.input });
  return [
    '--prompt', prompt,
    '--output-format', 'stream-json',
    ...(request.model && request.model !== KIMI_MODEL ? ['--model', request.model] : []),
    ...(session ? ['--session', session] : ['--agent-file', agentFile]),
  ];
}

export function readKimiResponse(stdout: string): AiChatResponse {
  let session = '';
  const messages = stdout.split('\n').filter(Boolean).flatMap((line) => {
    const event = object(JSON.parse(line) as unknown);
    if (event.role === 'meta' && event.type === 'session.resume_hint') {
      session = event.session_id as string;
      return [];
    }
    return event.role === 'assistant' && typeof event.content === 'string' ? [event.content] : [];
  });
  const content = messages[0];
  if (!session || messages.length !== 1 || content === undefined) {
    throw new Error('Kimi returned an invalid session reply.');
  }
  const response = object(JSON.parse(content) as unknown);
  if (typeof response.text !== 'string' || !Array.isArray(response.calls)) {
    throw new Error('Kimi did not follow Brain’s reply format.');
  }
  const calls: AiToolCall[] = response.calls.map((value) => {
    const call = object(value);
    if (typeof call.name !== 'string') throw new Error('Kimi returned an invalid tool call.');
    return { id: `kimi-${randomUUID()}`, name: call.name, input: object(call.input) };
  });
  return {
    history: [{ sessionId: session }],
    text: response.text,
    calls,
    stop: calls.length > 0 ? 'tools' : 'end',
  };
}

export function kimiExecutable(): string | null {
  const installed = join(homedir(), '.kimi-code', 'bin', 'kimi');
  if (existsSync(installed)) return installed;
  for (const directory of (process.env.PATH ?? '').split(':')) {
    if (directory && existsSync(join(directory, 'kimi'))) return join(directory, 'kimi');
  }
  return null;
}

export function prepareKimi(dataDirectory: string): { executable: string; agentFile: string; cwd: string } {
  const executable = kimiExecutable();
  if (!executable) throw new Error('Kimi Code CLI was not found. Install it, then restart Brain.');
  const cwd = join(resolve(dataDirectory), 'kimi-chat');
  mkdirSync(cwd, { recursive: true });
  const agentFile = join(cwd, 'brain-agent.md');
  writeFileSync(agentFile, AGENT, { mode: 0o600 });
  return { executable, agentFile, cwd };
}

export async function chatKimi(request: AiChatRequest, dataDirectory: string, signal?: AbortSignal): Promise<AiChatResponse> {
  const { executable, agentFile, cwd } = prepareKimi(dataDirectory);
  return new Promise<AiChatResponse>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('The owner stopped this run.'));
      return;
    }
    const child = spawn(executable, kimiArguments(request, agentFile), {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const killChild = killProcessTree(child);
    const cancel = (): void => { killChild(); };
    signal?.addEventListener('abort', cancel, { once: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { killChild(); }, TIMEOUT_MS);
    timer.unref();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length >= OUTPUT_LIMIT) {
        killChild();
        return;
      }
      stdout += chunk.slice(0, OUTPUT_LIMIT - stdout.length);
      if (stdout.length >= OUTPUT_LIMIT) killChild();
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-16_000);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(error);
    });
    child.once('close', (code, processSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) {
        reject(new Error('The owner stopped this run.'));
        return;
      }
      if (code !== 0) {
        const detail = stderr.replace(/^See log:.*$/gm, '').trim().slice(-2_000) || `exit ${String(code)}`;
        const reason = processSignal === 'SIGTERM' ? 'Kimi took too long or returned too much output.' : detail;
        const login = /sign[ -]?in|login|unauthorized|\b401\b/i.test(reason) ? ' Run kimi login in Terminal.' : '';
        reject(new Error(`Kimi Code could not answer. ${reason}${login}`));
        return;
      }
      try {
        resolve(readKimiResponse(stdout));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}
