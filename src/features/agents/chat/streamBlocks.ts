import type { OrchMessage } from '@/core/desktop/orchestrationBridge';
import type { AgentStreamItem } from '../cli/terminalAnsi';

export interface PairedToolStep {
  id: string;
  toolName: string;
  category: NonNullable<AgentStreamItem['toolCategory']>;
  target: string;
  output?: string;
  isError: boolean;
  running: boolean;
}

export type StreamBlock =
  | { kind: 'thinking'; id: string; text: string }
  | { kind: 'tools'; id: string; steps: PairedToolStep[] }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'usage'; id: string; meta?: string }
  | { kind: 'error'; id: string; title: string; body?: string };

export interface ConversationTurn {
  id: string;
  userPrompt: string;
  replies: OrchMessage[];
  questions: OrchMessage[];
  answers: OrchMessage[];
  escalations: OrchMessage[];
  verifications: OrchMessage[];
}

export function formatToolVerb(
  category: NonNullable<AgentStreamItem['toolCategory']>,
  rawName: string,
  running: boolean,
): string {
  const n = rawName.toLowerCase();
  if (category === 'agent') return running ? 'Delegating' : 'Agent';
  if (category === 'shell') return running ? 'Running' : 'Ran';
  if (category === 'read') return running ? 'Reading' : 'Read';
  if (category === 'edit') {
    if (/write|create/.test(n)) return running ? 'Writing' : 'Wrote';
    if (/delete|remove/.test(n)) return running ? 'Removing' : 'Removed';
    return running ? 'Editing' : 'Edited';
  }
  if (category === 'search') return running ? 'Searching' : 'Searched';
  if (category === 'web') return running ? 'Fetching' : 'Fetched';
  return rawName;
}

/** Pairs tool_use + tool_result events into quiet disclosures while keeping prose primary. */
export function buildStreamBlocks(
  items: readonly AgentStreamItem[],
  isWorking: boolean,
): StreamBlock[] {
  const blocks: StreamBlock[] = [];
  const stepByToolId = new Map<string, PairedToolStep>();
  let openTools: PairedToolStep[] = [];
  let lastToolStep: PairedToolStep | null = null;

  const flushTools = (): void => {
    if (openTools.length === 0) return;
    blocks.push({
      kind: 'tools',
      id: `tools_${openTools[0]?.id ?? String(blocks.length)}`,
      steps: openTools,
    });
    openTools = [];
  };

  for (const item of items) {
    if (item.kind === 'init' || item.kind === 'raw') continue;

    if (item.kind === 'thinking') {
      flushTools();
      const text = (item.body ?? item.title).trim();
      if (!text) continue;
      const prev = blocks.at(-1);
      if (prev?.kind === 'thinking') {
        prev.text = `${prev.text}\n\n${text}`;
      } else {
        blocks.push({ kind: 'thinking', id: item.id, text });
      }
      continue;
    }

    if (item.kind === 'tool_use') {
      const step: PairedToolStep = {
        id: item.id,
        toolName: item.title,
        category: item.toolCategory ?? 'other',
        target: item.body ?? '',
        isError: item.isError === true,
        running: false,
      };
      openTools.push(step);
      lastToolStep = step;
      if (item.toolId) stepByToolId.set(item.toolId, step);
      continue;
    }

    if (item.kind === 'tool_result') {
      const matched = (item.toolId ? stepByToolId.get(item.toolId) : undefined) ?? lastToolStep;
      if (matched && matched.output === undefined) {
        if (item.body) matched.output = item.body;
        if (item.isError) matched.isError = true;
      } else if (item.body) {
        openTools.push({
          id: item.id,
          toolName: item.title,
          category: 'other',
          target: item.body.split('\n')[0]?.slice(0, 120) ?? '',
          output: item.body,
          isError: item.isError === true,
          running: false,
        });
      }
      continue;
    }

    if (item.kind === 'assistant') {
      flushTools();
      const text = item.title.trim();
      if (!text) continue;
      const prev = blocks.at(-1);
      if (prev?.kind === 'assistant') {
        if (prev.text.trim() !== text) {
          prev.text = `${prev.text}\n\n${text}`;
        }
      } else {
        blocks.push({ kind: 'assistant', id: item.id, text });
      }
      continue;
    }

    if (item.kind === 'usage') {
      flushTools();
      blocks.push({
        kind: 'usage',
        id: item.id,
        ...(item.meta !== undefined ? { meta: item.meta } : {}),
      });
      continue;
    }

    flushTools();
    blocks.push({
      kind: 'error',
      id: item.id,
      title: item.title,
      ...(item.body !== undefined ? { body: item.body } : {}),
    });
  }
  flushTools();

  if (isWorking) {
    const lastBlock = blocks.at(-1);
    if (lastBlock?.kind === 'tools') {
      const lastStep = lastBlock.steps.at(-1);
      if (lastStep && lastStep.output === undefined && !lastStep.isError) {
        lastStep.running = true;
      }
    }
  }

  return blocks;
}

/** Heals legacy persisted replies where an opening paragraph was duplicated as a summary prefix. */
export function cleanDuplicateLead(raw: string): string {
  const trimmed = raw.trim();
  const splitAt = trimmed.indexOf('\n\n');
  if (splitAt <= 0) return trimmed;
  const first = trimmed.slice(0, splitAt).trim();
  const rest = trimmed.slice(splitAt + 2).trim();
  if (first.length >= 24 && rest.startsWith(first)) return rest;
  return trimmed;
}

export function summarizeToolSteps(steps: readonly PairedToolStep[]): string {
  if (steps.length === 1) {
    const s = steps[0];
    if (!s) return '1 step';
    const verb = formatToolVerb(s.category, s.toolName, s.running);
    const shortTarget = s.target ? ` ${s.target.slice(0, 68)}` : '';
    return `${verb}${shortTarget}`;
  }
  const counts = new Map<string, number>();
  for (const s of steps) {
    const label =
      s.category === 'agent'
        ? 'agent calls'
        : s.category === 'read'
          ? 'files read'
          : s.category === 'edit'
            ? 'edits'
            : s.category === 'shell'
              ? 'commands'
              : s.category === 'search'
                ? 'searches'
                : s.category === 'web'
                  ? 'web lookups'
                  : 'tool calls';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .slice(0, 3)
    .map(([label, n]) => `${String(n)} ${n === 1 ? label.replace(/s$/, '') : label}`)
    .join(' · ');
}

export function deriveLiveActivityLabel(blocks: readonly StreamBlock[], agentLabel: string): string {
  const last = blocks.at(-1);
  if (!last) return `Thinking with ${agentLabel}…`;
  if (last.kind === 'thinking') {
    const firstLine = last.text.split('\n')[0]?.trim() ?? '';
    return firstLine ? `${firstLine.slice(0, 88)}…` : 'Thinking…';
  }
  if (last.kind === 'assistant') return 'Writing…';
  if (last.kind === 'tools') {
    const step = last.steps.at(-1);
    if (step) {
      const verb = formatToolVerb(step.category, step.toolName, true);
      const target = step.target ? ` ${step.target.slice(0, 64)}` : '';
      return `${verb}${target}…`;
    }
  }
  return `Working with ${agentLabel}…`;
}

function normalizeForDedup(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isDuplicateText(a: string, b: string): boolean {
  const na = normalizeForDedup(a);
  const nb = normalizeForDedup(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (nb.length >= 24 && na.includes(nb)) return true;
  if (na.length >= 24 && nb.includes(na) && na.length > nb.length * 0.85) return true;
  return false;
}

export function looksLikeWorkspacePath(value: string): boolean {
  const clean = value.trim();
  if (!clean || clean.includes(' ') || clean.startsWith('/') || clean.startsWith('-')) return false;
  return /\.[A-Za-z0-9]{1,8}(?::\d+)?$/.test(clean);
}

export function buildConversationTurns(
  initialPrompt: string,
  messages: readonly OrchMessage[],
): ConversationTurn[] {
  const ordered = [...messages].sort((a, b) => a.createdAt - b.createdAt);
  const turns: ConversationTurn[] = [
    {
      id: 'turn_0',
      userPrompt: initialPrompt,
      replies: [],
      questions: [],
      answers: [],
      escalations: [],
      verifications: [],
    },
  ];

  for (const msg of ordered) {
    if (msg.kind === 'steer') {
      turns.push({
        id: `turn_${msg.id}`,
        userPrompt: msg.body,
        replies: [],
        questions: [],
        answers: [],
        escalations: [],
        verifications: [],
      });
      continue;
    }
    const current = turns.at(-1);
    if (!current) continue;
    if (msg.kind === 'worker_done') current.replies.push(msg);
    else if (msg.kind === 'question') current.questions.push(msg);
    else if (msg.kind === 'answer') current.answers.push(msg);
    else if (msg.kind === 'escalation') current.escalations.push(msg);
    else if (msg.kind === 'verification') current.verifications.push(msg);
  }

  return turns;
}
