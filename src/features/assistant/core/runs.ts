import type { AgentCheckpoint } from './agent';
import type { AiChatResponse, AiToolCall, AiToolResult } from '@/core/desktop/aiBridge';
import { isAiProvider, isAiThinking } from '@/core/desktop/aiBridge';

export const RUN_STATUSES = ['running', 'waiting_for_approval', 'interrupted', 'failed', 'cancelled', 'completed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface RunStep {
  at: number;
  kind: 'model' | 'tool' | 'approval' | 'status';
  label: string;
  isError?: boolean;
}

export interface AgentRun {
  id: string;
  status: RunStatus;
  createdAt: number;
  updatedAt: number;
  checkpoint: AgentCheckpoint | null;
  steps: RunStep[];
  error: string | null;
}

export const MAX_RUN_STEPS = 100;

function isCall(value: unknown): value is AiToolCall {
  if (typeof value !== 'object' || value === null) return false;
  const call = value as Partial<AiToolCall>;
  return typeof call.id === 'string' && typeof call.name === 'string' && typeof call.input === 'object' && !Array.isArray(call.input);
}

function isRan(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const ran = value as { kind?: unknown; content?: unknown; note?: unknown; change?: { kind?: unknown } };
  return ran.kind === 'result'
    ? typeof ran.content === 'string' && typeof ran.note === 'string'
    : ran.kind === 'change' && typeof ran.change === 'object' && typeof ran.change.kind === 'string';
}

function isCheckpoint(value: unknown): value is AgentCheckpoint {
  if (typeof value !== 'object' || value === null) return false;
  const checkpoint = value as Partial<AgentCheckpoint>;
  const session = checkpoint.session;
  const rawInput = checkpoint.input as unknown;
  if (!session || !isAiProvider(session.provider) || typeof session.model !== 'string' || !isAiThinking(session.thinking) || !Array.isArray(session.history) || (session.runId !== undefined && typeof session.runId !== 'string')) return false;
  if (typeof rawInput !== 'object' || rawInput === null) return false;
  const input = rawInput as { text?: unknown; results?: unknown };
  if (!(typeof input.text === 'string' || (Array.isArray(input.results) && input.results.every((result) => typeof result === 'object' && result !== null && typeof (result as { content?: unknown }).content === 'string')))) return false;
  if (!Number.isInteger(checkpoint.toolCalls) || (checkpoint.toolCalls ?? -1) < 0 || (checkpoint.toolCalls ?? 33) > 32) return false;
  if (!Number.isInteger(checkpoint.round) || (checkpoint.round ?? -1) < 0 || (checkpoint.round ?? 13) > 12) return false;
  if (checkpoint.work === null) return true;
  if (!checkpoint.work || typeof checkpoint.work !== 'object' || !Array.isArray(checkpoint.work.calls) || !Array.isArray(checkpoint.work.rejected) || !Array.isArray(checkpoint.work.ran)) return false;
  return (
    checkpoint.work.calls.every(isCall) &&
    checkpoint.work.rejected.every(isCall) &&
    (checkpoint.work.activeCall === null || isCall(checkpoint.work.activeCall)) &&
    checkpoint.work.ran.length <= checkpoint.work.calls.length &&
    (checkpoint.work.ran as unknown[]).every(isRan)
  );
}

function readStep(value: unknown): RunStep[] {
  if (typeof value !== 'object' || value === null) return [];
  const step = value as Record<string, unknown>;
  const kinds: readonly RunStep['kind'][] = ['model', 'tool', 'approval', 'status'];
  const kind = kinds.find((candidate) => candidate === step.kind);
  if (typeof step.at !== 'number' || !Number.isFinite(step.at) || !kind || typeof step.label !== 'string') return [];
  return [{ at: step.at, kind, label: step.label.slice(0, 500), ...(step.isError === true ? { isError: true } : {}) }];
}

/** A damaged local checkpoint is never executed. The conversation remains usable. */
export function readRun(value: unknown): AgentRun | null {
  if (typeof value !== 'object' || value === null) return null;
  const run = value as Partial<AgentRun>;
  if (
    typeof run.id !== 'string' || run.id.length === 0 || run.id.length > 128 ||
    !RUN_STATUSES.some((status) => status === run.status) ||
    typeof run.createdAt !== 'number' || !Number.isFinite(run.createdAt) ||
    typeof run.updatedAt !== 'number' || !Number.isFinite(run.updatedAt) ||
    (run.checkpoint !== null && !isCheckpoint(run.checkpoint)) ||
    !Array.isArray(run.steps) ||
    (run.error !== null && typeof run.error !== 'string')
  ) return null;
  const status = RUN_STATUSES.find((candidate) => candidate === run.status);
  if (!status) return null;
  return {
    id: run.id,
    status: status === 'running' ? 'interrupted' : status,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    checkpoint: run.checkpoint,
    steps: (run.steps as unknown[]).flatMap(readStep).slice(-MAX_RUN_STEPS),
    error: run.error ?? null,
  };
}

export function newRun(id: string, checkpoint: AgentCheckpoint, now = Date.now()): AgentRun {
  return { id, status: 'running', createdAt: now, updatedAt: now, checkpoint, steps: [], error: null };
}

export function trace(run: AgentRun, kind: RunStep['kind'], label: string, isError = false): AgentRun {
  return {
    ...run,
    updatedAt: Date.now(),
    steps: [...run.steps, { at: Date.now(), kind, label, ...(isError ? { isError: true } : {}) }].slice(-MAX_RUN_STEPS),
  };
}

export function checkpoint(run: AgentRun, next: AgentCheckpoint): AgentRun {
  return { ...trace(run, 'status', next.work?.activeCall ? `Running ${next.work.activeCall.name}` : 'Checkpoint saved'), checkpoint: next };
}

export function modelCompleted(run: AgentRun, response: AiChatResponse): AgentRun {
  return trace(run, 'model', response.stop === 'tools' ? `${String(response.calls.length)} tool ${response.calls.length === 1 ? 'call' : 'calls'} proposed` : 'Reply received');
}

export function settleRun(run: AgentRun, status: Exclude<RunStatus, 'running' | 'waiting_for_approval'>, error: string | null = null): AgentRun {
  return {
    ...trace(run, 'status', status === 'completed' ? 'Run completed' : status === 'cancelled' ? 'Run stopped' : 'Run interrupted', error !== null),
    status,
    error,
    checkpoint: status === 'completed' || (status === 'cancelled' && !run.checkpoint?.work?.activeCall) ? null : run.checkpoint,
  };
}

export const uncertainAction = (run: AgentRun): AiToolCall | null => run.checkpoint?.work?.activeCall ?? null;

export function abandonedResults(run: AgentRun, waiting: AiToolResult[] | null): AiToolResult[] {
  if (waiting) return waiting;
  const current = run.checkpoint;
  const stopped = (call: AiToolCall): AiToolResult => ({ id: call.id, name: call.name, content: 'The owner stopped this run before this action was completed. Do not retry it.', isError: true });
  if (current?.work) return current.work.calls.map((call, index) => {
    const completed = current.work?.ran[index];
    return completed?.kind === 'result'
      ? { id: call.id, name: call.name, content: completed.content, ...(completed.isError ? { isError: true } : {}) }
      : stopped(call);
  });
  if (current && 'results' in current.input) return current.input.results;
  return [];
}

/** Close unresolved tool calls locally; cancel must not trigger another model request. */
export function abandonedSession(run: AgentRun, history: unknown[], waiting: AiToolResult[] | null): unknown[] {
  if (run.checkpoint?.session.provider === 'kimi') return history;
  const results = abandonedResults(run, waiting);
  if (!run.checkpoint || results.length === 0) return history;
  const provider = run.checkpoint.session.provider;
  if (provider === 'anthropic') {
    return [...history, { role: 'user', content: results.map((result) => ({ type: 'tool_result', tool_use_id: result.id, content: result.content, ...(result.isError ? { is_error: true } : {}) })) }];
  }
  if (provider === 'gemini') {
    return [...history, { role: 'user', parts: results.map((result) => ({ functionResponse: { name: result.name, ...(result.id.startsWith('local-call-') ? {} : { id: result.id }), response: { error: result.content } } })) }];
  }
  return [...history, ...results.map((result) => ({ role: 'tool', tool_call_id: result.id, content: result.content }))];
}
