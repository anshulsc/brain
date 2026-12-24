import {
  isOrchActivityKind,
  type OrchActivityEvent,
  type OrchActivityEventInput,
  type OrchActivityKind,
  type OrchActivityToolPayload,
  type OrchDispatchStatus,
  type OrchVerificationState,
} from '../../../shared/ipc/orchestration.js';

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid activity ${label}.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Invalid activity ${label}.`);
  return value;
}

function nullableText(value: unknown, label: string): string | null {
  if (value !== null && typeof value !== 'string') throw new Error(`Invalid activity ${label}.`);
  return value;
}

function integer(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`Invalid activity ${label}.`);
  }
  return value;
}

function verificationState(value: unknown): OrchVerificationState {
  const state = record(value, 'verification state');
  if (
    state.status !== 'idle' &&
    state.status !== 'running' &&
    state.status !== 'passed' &&
    state.status !== 'failed'
  ) {
    throw new Error('Invalid activity verification status.');
  }
  if (!Array.isArray(state.checks)) throw new Error('Invalid activity verification checks.');
  return {
    status: state.status,
    attempt: integer(state.attempt, 'verification attempt'),
    maxAttempts: integer(state.maxAttempts, 'verification maximum attempts'),
    updatedAt: integer(state.updatedAt, 'verification timestamp'),
    checks: state.checks.map((entry) => {
      const check = record(entry, 'verification check');
      if (typeof check.passed !== 'boolean')
        throw new Error('Invalid activity verification result.');
      return {
        name: text(check.name, 'verification name'),
        command: text(check.command, 'verification command'),
        passed: check.passed,
        exitCode: integer(check.exitCode, 'verification exit code'),
        durationMs: integer(check.durationMs, 'verification duration'),
        outputTail: text(check.outputTail, 'verification output'),
      };
    }),
  };
}

function toolPayload(value: unknown): OrchActivityToolPayload {
  const payload = record(value, 'tool payload');
  return {
    toolCallId: text(payload.toolCallId, 'tool-call ID'),
    title: text(payload.title, 'tool title'),
    toolKind: text(payload.toolKind, 'tool kind'),
    status: text(payload.status, 'tool status'),
    input: nullableText(payload.input, 'tool input'),
    output: nullableText(payload.output, 'tool output'),
    turnId: text(payload.turnId, 'turn ID'),
  };
}

export function parseActivityPayload(
  kind: OrchActivityKind,
  value: unknown,
): OrchActivityEvent['payload'] {
  const payload = record(value, 'payload');
  switch (kind) {
    case 'user_delta':
    case 'assistant_delta':
      return { delta: text(payload.delta, 'text delta'), turnId: text(payload.turnId, 'turn ID') };
    case 'tool_start':
    case 'tool_update':
    case 'tool_finish':
      return toolPayload(payload);
    case 'permission': {
      if (payload.outcome !== 'approved' && payload.outcome !== 'rejected') {
        throw new Error('Invalid activity permission outcome.');
      }
      return {
        toolCallId: nullableText(payload.toolCallId, 'permission tool-call ID'),
        title: text(payload.title, 'permission title'),
        toolKind: text(payload.toolKind, 'permission tool kind'),
        outcome: payload.outcome,
        optionId: nullableText(payload.optionId, 'permission option ID'),
        turnId: text(payload.turnId, 'turn ID'),
      };
    }
    case 'verification':
      return { state: verificationState(payload.state) };
    case 'checkpoint': {
      if (payload.action !== 'created' && payload.action !== 'restored') {
        throw new Error('Invalid activity checkpoint action.');
      }
      return {
        checkpointId: text(payload.checkpointId, 'checkpoint ID'),
        action: payload.action,
        turnIndex: integer(payload.turnIndex, 'checkpoint turn'),
        label: text(payload.label, 'checkpoint label'),
        commitSha: text(payload.commitSha, 'checkpoint commit'),
      };
    }
    case 'status': {
      const statuses: readonly OrchDispatchStatus[] = [
        'starting',
        'running',
        'waiting_gate',
        'settled',
        'failed',
        'stopped',
      ];
      if (!statuses.some((status) => status === payload.status)) {
        throw new Error('Invalid activity dispatch status.');
      }
      if (
        payload.outcome !== null &&
        payload.outcome !== 'succeeded' &&
        payload.outcome !== 'failed'
      ) {
        throw new Error('Invalid activity dispatch outcome.');
      }
      return {
        status: payload.status as OrchDispatchStatus,
        outcome: payload.outcome,
        detail: nullableText(payload.detail, 'status detail'),
      };
    }
    case 'error':
      return {
        message: text(payload.message, 'error message'),
        turnId: nullableText(payload.turnId, 'turn ID'),
      };
    case 'outcome_unknown':
      return {
        reason: text(payload.reason, 'outcome reason'),
        detail: text(payload.detail, 'outcome detail'),
        toolCallId: nullableText(payload.toolCallId, 'outcome tool-call ID'),
        turnId: nullableText(payload.turnId, 'turn ID'),
      };
  }
}

export function validateActivityInput(input: OrchActivityEventInput): void {
  parseActivityPayload(input.kind, input.payload);
  if (input.id !== undefined && !input.id.trim())
    throw new Error('Activity event ID cannot be empty.');
  if (input.createdAt !== undefined) integer(input.createdAt, 'timestamp');
}

export function mapActivityRow(row: Record<string, unknown>): OrchActivityEvent {
  const rawKind = text(row.kind, 'kind');
  if (!isOrchActivityKind(rawKind)) throw new Error('Invalid activity event kind.');
  const sequence = integer(row.sequence, 'sequence');
  if (sequence < 1) throw new Error('Invalid activity sequence.');
  const rawPayload: unknown = JSON.parse(text(row.payload_json, 'payload JSON'));
  return {
    id: text(row.id, 'event ID'),
    runId: text(row.run_id, 'run ID'),
    dispatchId: text(row.dispatch_id, 'dispatch ID'),
    sessionId: nullableText(row.session_id, 'session ID'),
    sequence,
    createdAt: integer(row.created_at, 'timestamp'),
    kind: rawKind,
    payload: parseActivityPayload(rawKind, rawPayload),
  } as OrchActivityEvent;
}
