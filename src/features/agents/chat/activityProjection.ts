import type {
  OrchActivityEvent,
  OrchActivityToolPayload,
} from '@/core/desktop/orchestrationBridge';
import type { AgentStreamItem } from '../cli/terminalAnsi';
import type { PairedToolStep, StreamBlock } from './streamBlocks';

type ToolCategory = NonNullable<AgentStreamItem['toolCategory']>;

function toolCategory(rawKind: string): ToolCategory {
  const kind = rawKind.toLowerCase();
  if (/bash|shell|exec|terminal|command/.test(kind)) return 'shell';
  if (/search|grep|glob|find/.test(kind)) return 'search';
  if (/fetch|browser|web|http/.test(kind)) return 'web';
  if (/agent|task|delegate/.test(kind)) return 'agent';
  if (/edit|write|create|delete|remove|patch|move|rename/.test(kind)) return 'edit';
  if (/read|open|view/.test(kind)) return 'read';
  return 'other';
}

function toolTarget(payload: OrchActivityToolPayload): string {
  if (!payload.input) return '';
  try {
    const parsed: unknown = JSON.parse(payload.input);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const input = parsed as Record<string, unknown>;
      for (const key of ['command', 'path', 'filePath', 'query', 'url']) {
        const value = input[key];
        if (typeof value === 'string' && value.trim()) return value;
      }
    }
  } catch {
    // ACP tool input is provider-defined and need not be JSON.
  }
  return payload.input;
}

export function isTranscriptActivity(event: OrchActivityEvent): boolean {
  return (
    event.kind === 'assistant_delta' ||
    event.kind === 'tool_start' ||
    event.kind === 'tool_update' ||
    event.kind === 'tool_finish' ||
    event.kind === 'error' ||
    event.kind === 'outcome_unknown'
  );
}

export function projectActivityEvents(events: readonly OrchActivityEvent[]): StreamBlock[] {
  const blocks: StreamBlock[] = [];
  const steps = new Map<string, PairedToolStep>();
  let openTools: PairedToolStep[] = [];

  const flushTools = (): void => {
    if (openTools.length === 0) return;
    blocks.push({ kind: 'tools', id: openTools[0]?.id ?? 'activity-tools', steps: openTools });
    openTools = [];
  };

  const toolStep = (
    event: OrchActivityEvent & { kind: 'tool_start' | 'tool_update' | 'tool_finish' },
  ): PairedToolStep => {
    const payload = event.payload;
    const key = `${payload.turnId}:${payload.toolCallId}`;
    const existing = steps.get(key);
    if (existing) return existing;
    const step: PairedToolStep = {
      id: `activity-tool-${event.id}`,
      toolName: payload.title || payload.toolKind,
      category: toolCategory(payload.toolKind),
      target: toolTarget(payload),
      isError: false,
      running: true,
      ...(payload.output !== null ? { output: payload.output } : {}),
    };
    steps.set(key, step);
    openTools.push(step);
    return step;
  };

  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const latestUserIndex = ordered.findLastIndex((event) => event.kind === 'user_delta');
  const latestTurn = latestUserIndex >= 0 ? ordered.slice(latestUserIndex + 1) : ordered;
  for (const event of latestTurn) {
    if (event.kind === 'assistant_delta') {
      if (!event.payload.delta) continue;
      flushTools();
      const previous = blocks.at(-1);
      if (
        previous?.kind === 'assistant' &&
        previous.id.startsWith(`activity-text-${event.payload.turnId}:`)
      ) {
        previous.text = `${previous.text}${event.payload.delta}`.trim();
      } else {
        blocks.push({
          kind: 'assistant',
          id: `activity-text-${event.payload.turnId}:${event.id}`,
          text: event.payload.delta.trim(),
        });
      }
      continue;
    }

    if (
      event.kind === 'tool_start' ||
      event.kind === 'tool_update' ||
      event.kind === 'tool_finish'
    ) {
      const step = toolStep(event);
      step.running = event.kind !== 'tool_finish';
      step.isError = event.payload.status === 'failed' || event.payload.status === 'cancelled';
      if (event.payload.input !== null) step.target = toolTarget(event.payload);
      if (event.payload.output !== null) step.output = event.payload.output;
      continue;
    }

    if (event.kind === 'error') {
      flushTools();
      blocks.push({
        kind: 'error',
        id: `activity-error-${event.id}`,
        title: event.payload.message,
      });
      continue;
    }

    if (event.kind === 'outcome_unknown') {
      flushTools();
      const toolSuffix = event.payload.toolCallId ? ` Tool: ${event.payload.toolCallId}.` : '';
      blocks.push({
        kind: 'error',
        id: `activity-unknown-${event.id}`,
        title: 'Action outcome unknown',
        body: `${event.payload.detail}${toolSuffix}`,
      });
    }
  }
  flushTools();
  return blocks;
}
