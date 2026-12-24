import type {
  AiBridge,
  AiInput,
  AiProvider,
  AiThinking,
  AiTool,
  AiToolCall,
  AiToolResult,
} from '@/core/desktop/aiBridge';
import type { Change } from './tools';

/** A model that keeps calling tools without finishing is stopped here, loudly. */
export const MAX_ROUNDS = 12;
export const MAX_CALLS_PER_ROUND = 8;
export const MAX_TOOL_CALLS = 32;

export interface AgentBudget {
  rounds: number;
  callsPerRound: number;
  toolCalls: number;
}

const DEFAULT_BUDGET: AgentBudget = {
  rounds: MAX_ROUNDS,
  callsPerRound: MAX_CALLS_PER_ROUND,
  toolCalls: MAX_TOOL_CALLS,
};

const PARALLEL_READS = new Set([
  'search_nodes',
  'get_node',
  'list_inbox',
  'list_habits',
  'list_calendars',
  'list_calendar_events',
  'list_due',
  'recent_activity',
  'get_project',
  'inspect_sharing',
  'list_recent',
  'list_unlinked',
  'current_view',
  'fetch_page',
  'web_search',
  'deep_web_search',
  'deep_research',
  'compare_sources',
  'deep_retrieve',
  'recall_memories',
  'read_pdf',
  'read_note',
  'list_cli_agents',
  'list_orchestration_runs',
  'inspect_orchestration_run',
]);

export interface Session {
  provider: AiProvider;
  model: string;
  thinking: AiThinking;
  history: unknown[];
  /** Groups this turn's requests so the Mac can cancel the provider or local process. */
  runId?: string;
}

export type Ran =
  | { kind: 'result'; content: string; note: string; isError?: boolean; nodeId?: string }
  | { kind: 'change'; change: Change };

export interface Pending {
  call: AiToolCall;
  change: Change;
}

export type Progress =
  /** A piece of the reply as it is written, then `text` with the whole of it. */
  | { kind: 'delta'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'activity'; note: string; isError: boolean; nodeId?: string };

export interface Step {
  history: unknown[];
  /** Changes waiting for the owner. Empty means the turn is over. */
  pending: Pending[];
  /** Results already known for the same batch; they go back with the decisions. */
  settled: AiToolResult[];
  stop: 'end' | 'limit' | 'refusal' | 'approval';
}

export interface Deps {
  chat: AiBridge['chat'];
  system: string;
  tools: AiTool[];
  run: (call: AiToolCall) => Promise<Ran>;
  onProgress: (progress: Progress) => void;
}

export interface AgentWork {
  calls: AiToolCall[];
  rejected: AiToolCall[];
  ran: Ran[];
  /** Non-null only while a non-read action is being executed. */
  activeCall: AiToolCall | null;
}

export interface AgentCheckpoint {
  session: Session;
  input: AiInput;
  round: number;
  toolCalls: number;
  work: AgentWork | null;
}

export interface AdvanceOptions {
  signal?: AbortSignal;
  checkpoint?: AgentCheckpoint;
  /** The owner reviewed the interrupted action and chose not to run it again. */
  skipInterrupted?: boolean;
  budget?: AgentBudget;
  onCheckpoint?: (checkpoint: AgentCheckpoint) => void;
}

export class AgentCancelled extends Error {
  constructor() {
    super('The owner stopped this run.');
    this.name = 'AgentCancelled';
  }
}

export class AgentInterrupted extends Error {
  readonly call: AiToolCall;

  constructor(call: AiToolCall) {
    super(`The last session stopped during ${call.name}. Review it before resuming.`);
    this.name = 'AgentInterrupted';
    this.call = call;
  }
}

export function initialCheckpoint(session: Session, input: AiInput): AgentCheckpoint {
  return { session, input, round: 0, toolCalls: 0, work: null };
}

/**
 * Drive the model until it stops or needs the owner. Independent reads in one batch
 * run together; writes and local actions stay ordered. Checkpoints contain results,
 * not transcript entries, so resuming starts a fresh provider view without duplicating
 * visible activity. Interrupted side effects require an explicit decision not to retry.
 */
export async function advance(
  deps: Deps,
  initialSession: Session,
  initialInput: AiInput,
  options: AdvanceOptions = {},
): Promise<Step> {
  let state = options.checkpoint ?? initialCheckpoint(initialSession, initialInput);
  const budget = options.budget ?? DEFAULT_BUDGET;
  let history = state.session.history;
  let next = state.input;
  const reads = new Map<string, Promise<Ran>>();
  const alreadyReported = options.checkpoint?.work?.ran.length ?? 0;
  const save = (): void => {
    options.onCheckpoint?.({
      session: { ...options.checkpoint?.session, ...initialSession, history },
      input: next,
      round: state.round,
      toolCalls: state.toolCalls,
      work: state.work ? { ...state.work, ran: [...state.work.ran] } : null,
    });
  };
  const check = (): void => {
    if (options.signal?.aborted) throw new AgentCancelled();
  };
  const runRead = (call: AiToolCall): Promise<Ran> => {
    const key = `${call.name}:${JSON.stringify(call.input)}`;
    const existing = reads.get(key);
    if (existing) return existing;
    const running = deps.run(call);
    reads.set(key, running);
    return running;
  };

  if (state.round >= budget.rounds) {
    throw new Error(`Stopped after ${String(budget.rounds)} rounds of tool calls without an answer.`);
  }
  for (; state.round < budget.rounds; state.round += 1) {
    check();
    if (!state.work) {
      save();
      const reply = await deps.chat(
        {
          provider: state.session.provider,
          model: state.session.model,
          thinking: state.session.thinking,
          system: deps.system,
          tools: state.toolCalls >= budget.toolCalls ? [] : deps.tools,
          history,
          input: next,
          ...(state.session.runId !== undefined ? { runId: state.session.runId } : {}),
        },
        (text) => {
          deps.onProgress({ kind: 'delta', text });
        },
      );
      check();
      history = reply.history;
      if (reply.notice) deps.onProgress({ kind: 'activity', note: reply.notice, isError: false });
      if (reply.text) deps.onProgress({ kind: 'text', text: reply.text });
      if (reply.stop !== 'tools') return { history, pending: [], settled: [], stop: reply.stop };

      const allowance = Math.min(budget.callsPerRound, Math.max(0, budget.toolCalls - state.toolCalls));
      const calls = reply.calls.slice(0, allowance);
      state = {
        ...state,
        toolCalls: state.toolCalls + calls.length,
        work: { calls, rejected: reply.calls.slice(allowance), ran: [], activeCall: null },
      };
      save();
    }

    const started = state.work;
    if (!started) throw new Error('The tool batch is missing from the checkpoint.');
    for (let index = started.ran.length; index < started.calls.length;) {
      const work = state.work;
      if (!work) throw new Error('The tool batch disappeared during execution.');
      check();
      const call = work.calls[index];
      if (!call) break;
      if (work.activeCall) {
        if (!options.skipInterrupted) throw new AgentInterrupted(work.activeCall);
        state.work = {
          ...work,
          ran: [...work.ran, {
            kind: 'result',
            content: 'The previous session stopped during this action. Its outcome is unknown; do not retry it. Explain what needs review.',
            note: `Skipped ${call.name}: its outcome could not be confirmed after the interruption`,
            isError: true,
          }],
          activeCall: null,
        };
        index += 1;
        save();
        continue;
      }
      if (!PARALLEL_READS.has(call.name)) {
        state.work = { ...work, activeCall: call };
        save();
        const ran = await deps.run(call);
        check();
        state.work = { ...work, ran: [...work.ran, ran], activeCall: null };
        reads.clear();
        save();
        index += 1;
        continue;
      }
      const batch: AiToolCall[] = [];
      while (index < work.calls.length && PARALLEL_READS.has(work.calls[index]?.name ?? '')) {
        const read = work.calls[index];
        if (read) batch.push(read);
        index += 1;
      }
      const ran = await Promise.all(batch.map(runRead));
      check();
      state.work = { ...work, ran: [...work.ran, ...ran] };
      save();
    }
    const work = state.work;
    if (!work) throw new Error('The completed tool batch is missing.');
    state.work = null;

    const settled: AiToolResult[] = [];
    const pending: Pending[] = [];
    for (const [index, ran] of work.ran.entries()) {
      const call = work.calls[index];
      if (!call) continue;
      if (ran.kind === 'change') {
        pending.push({ call, change: ran.change });
        continue;
      }
      if (index >= alreadyReported) {
        deps.onProgress({
          kind: 'activity',
          note: ran.note,
          isError: ran.isError === true,
          ...(ran.nodeId !== undefined ? { nodeId: ran.nodeId } : {}),
        });
      }
      settled.push({
        id: call.id,
        name: call.name,
        content: ran.content,
        ...(ran.isError ? { isError: true } : {}),
      });
    }
    if (work.rejected.length > 0) {
      const content = `Not run: tool limits allow at most ${String(budget.callsPerRound)} calls in one batch and ${String(budget.toolCalls)} in this turn. Use fewer, more focused calls or synthesize the evidence already returned.`;
      deps.onProgress({ kind: 'activity', note: content, isError: true });
      settled.push(
        ...work.rejected.map((call) => ({ id: call.id, name: call.name, content, isError: true })),
      );
    }
    if (state.toolCalls >= budget.toolCalls) {
      deps.onProgress({
        kind: 'activity',
        note: `Reached the ${String(budget.toolCalls)}-call turn budget; answering from the evidence already collected.`,
        isError: false,
      });
    }
    next = { results: settled };
    save();
    if (pending.length > 0) return { history, pending, settled, stop: 'approval' };
  }
  throw new Error(`Stopped after ${String(budget.rounds)} rounds of tool calls without an answer.`);
}
