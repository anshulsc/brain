/**
 * Pure ANSI SGR terminal color parser, semantic line classifier, and
 * structured NDJSON stream parser for Claude Code / Kimi / Gemini / Codex / OpenCode.
 */

export interface AnsiStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export interface AnsiSegment {
  text: string;
  style: AnsiStyle;
}

export type TerminalLineTone =
  'plain' | 'prompt' | 'pass' | 'error' | 'warn' | 'diff-add' | 'diff-del' | 'diff-hunk' | 'meta';

// Maps ANSI SGR foreground colors to Brain's dark+light-safe CSS palette tokens.
const ANSI_FG: Record<number, string> = {
  30: 'text-ink-faint',
  31: 'text-negative',
  32: 'text-positive',
  33: 'text-warning',
  34: 'text-area-career',
  35: 'text-area-culture',
  36: 'text-area-craft',
  37: 'text-ink',
  90: 'text-ink-faint',
  91: 'text-negative',
  92: 'text-positive',
  93: 'text-warning',
  94: 'text-area-research',
  95: 'text-area-culture',
  96: 'text-area-craft',
  97: 'text-ink-hi',
};

const ANSI_BG: Record<number, string> = {
  40: 'bg-inset',
  41: 'bg-negative/18',
  42: 'bg-positive/18',
  43: 'bg-warning/18',
  44: 'bg-area-career/18',
  45: 'bg-area-culture/18',
  46: 'bg-area-craft/18',
  47: 'bg-raised',
  100: 'bg-raised',
  101: 'bg-negative/22',
  102: 'bg-positive/22',
  103: 'bg-warning/22',
  104: 'bg-area-research/22',
  105: 'bg-area-culture/22',
  106: 'bg-area-craft/22',
  107: 'bg-raised',
};

// Strip OSC (window titles) and non-SGR CSI cursor controls without losing SGR `\x1b[...m`.
// eslint-disable-next-line no-control-regex
const NON_SGR_ESCAPE_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g;
// eslint-disable-next-line no-control-regex
const SGR_RE = /\x1b\[([0-9;]*)m/g;

function map256Color(index: number): string {
  if (index < 8) return ANSI_FG[30 + index] ?? 'text-ink';
  if (index < 16) return ANSI_FG[90 + (index - 8)] ?? 'text-ink-hi';
  if (index >= 232) return index < 244 ? 'text-ink-faint' : 'text-ink';
  // 6x6x6 color cube approximation mapped to Brain's semantic jewel pigments.
  const n = index - 16;
  const r = Math.floor(n / 36);
  const g = Math.floor((n % 36) / 6);
  const b = n % 6;
  if (r >= 4 && g <= 2 && b <= 2) return 'text-negative';
  if (g >= 4 && r <= 2 && b <= 3) return 'text-positive';
  if (r >= 4 && g >= 3 && b <= 2) return 'text-warning';
  if (r >= 4 && g >= 2 && b <= 1) return 'text-accent';
  if (b >= 4 && r <= 2 && g >= 3) return 'text-area-craft';
  if (b >= 4 && r <= 2) return 'text-area-career';
  if (r >= 3 && b >= 3) return 'text-area-culture';
  return 'text-area-research';
}

export function hasAnsiCodes(text: string): boolean {
  return text.includes('\x1b[');
}

/** Parses one line of ANSI SGR terminal text into styled segments. */
export function parseAnsiLine(rawLine: string): AnsiSegment[] {
  const cleaned = rawLine.replace(NON_SGR_ESCAPE_RE, '');
  const segments: AnsiSegment[] = [];
  let style: AnsiStyle = {};
  let last = 0;

  SGR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SGR_RE.exec(cleaned)) !== null) {
    if (match.index > last) {
      segments.push({ text: cleaned.slice(last, match.index), style: { ...style } });
    }
    const rawParams = match[1] ?? '';
    const codes =
      rawParams === '' ? [0] : rawParams.split(';').map((n) => Number.parseInt(n || '0', 10));
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i] ?? 0;
      if (code === 0) {
        style = {};
      } else if (code === 1) {
        style = { ...style, bold: true };
      } else if (code === 2) {
        style = { ...style, dim: true };
      } else if (code === 3) {
        style = { ...style, italic: true };
      } else if (code === 4) {
        style = { ...style, underline: true };
      } else if (code === 22) {
        style = { ...style, bold: false, dim: false };
      } else if (code === 23) {
        style = { ...style, italic: false };
      } else if (code === 24) {
        style = { ...style, underline: false };
      } else if (code === 39) {
        const next = { ...style };
        delete next.fg;
        style = next;
      } else if (code === 49) {
        const next = { ...style };
        delete next.bg;
        style = next;
      } else if (code === 38 && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        style = { ...style, fg: map256Color(codes[i + 2] ?? 7) };
        i += 2;
      } else if (code === 38 && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        const r = codes[i + 2] ?? 0;
        const g = codes[i + 3] ?? 0;
        const b = codes[i + 4] ?? 0;
        const approx =
          16 +
          Math.round((r / 255) * 5) * 36 +
          Math.round((g / 255) * 5) * 6 +
          Math.round((b / 255) * 5);
        style = { ...style, fg: map256Color(approx) };
        i += 4;
      } else if (code in ANSI_FG) {
        const fgColor = ANSI_FG[code];
        if (fgColor) style = { ...style, fg: fgColor };
      } else if (code in ANSI_BG) {
        const bgColor = ANSI_BG[code];
        if (bgColor) style = { ...style, bg: bgColor };
      }
    }
    last = match.index + match[0].length;
  }

  if (last < cleaned.length) {
    segments.push({ text: cleaned.slice(last), style: { ...style } });
  }
  return segments;
}

/** Semantic line classification for plain (non-ANSI) terminal output. */
export function classifyTerminalLine(line: string): TerminalLineTone {
  const trimmed = line.trim();
  if (!trimmed) return 'plain';
  if (/^(\$|❯|➜|>)\s+/.test(trimmed)) return 'prompt';
  if (line.startsWith('@@') && line.includes('@@')) return 'diff-hunk';
  if (line.startsWith('+') && !line.startsWith('+++')) return 'diff-add';
  if (line.startsWith('-') && !line.startsWith('---')) return 'diff-del';
  if (/^(✓|✔|PASS\b|ok\b|\s*✓)|passed\b|built in \d/i.test(trimmed)) return 'pass';
  if (
    /^(✗|✖|×|FAIL\b|ERR!|ERROR\b|Error:|TypeError:|SyntaxError:|ReferenceError:|panic:)|\bexit(?:ed)? with code [1-9]|\b[1-9]\d* failed\b/i.test(
      trimmed,
    )
  ) {
    return 'error';
  }
  if (/^(⚠|WARN\b|warning\b|deprecated\b)|\bwarning\b/i.test(trimmed)) return 'warn';
  if (/^(•|▸|▶|info\b|\[[\w-]+\])/i.test(trimmed)) return 'meta';
  return 'plain';
}

/* ── Structured Agent CLI NDJSON Stream Parser ────────────────────────────── */

export type AgentStreamItemKind =
  'init' | 'thinking' | 'tool_use' | 'tool_result' | 'assistant' | 'usage' | 'error' | 'raw';

export interface AgentStreamItem {
  id: string;
  kind: AgentStreamItemKind;
  title: string;
  body?: string;
  toolId?: string;
  toolCategory?: 'shell' | 'read' | 'edit' | 'search' | 'web' | 'agent' | 'other';
  isError?: boolean;
  meta?: string;
}

function asRec(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function classifyTool(name: string): NonNullable<AgentStreamItem['toolCategory']> {
  const n = name.toLowerCase();
  if (/subagent|dispatch|delegate|spawn|brain-orch|^agent$|^task$/.test(n)) return 'agent';
  if (/bash|shell|exec|terminal|command|run/.test(n)) return 'shell';
  if (/edit|write|patch|create|delete|replace|notebook|apply/.test(n)) return 'edit';
  if (/read|cat|view|open|file/.test(n)) return 'read';
  if (/grep|glob|find|search|ls|list/.test(n)) return 'search';
  if (/web|fetch|http|browser|url/.test(n)) return 'web';
  return 'other';
}

function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('{')) {
      try {
        return summarizeToolInput(JSON.parse(trimmed));
      } catch {
        return trimmed.slice(0, 220);
      }
    }
    return trimmed.slice(0, 220);
  }
  const rec = asRec(input);
  if (!rec) return '';
  for (const key of [
    'command',
    'cmd',
    'file_path',
    'path',
    'target_file',
    'pattern',
    'query',
    'url',
    'description',
  ]) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 240);
  }
  const compact = JSON.stringify(rec);
  return compact.length > 220 ? `${compact.slice(0, 217)}…` : compact;
}

function extractToolResultText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((c) => {
        if (typeof c === 'string') return c;
        const rec = asRec(c);
        return str(rec?.text) || str(rec?.content);
      })
      .filter(Boolean)
      .join('\n');
  }
  const rec = asRec(value);
  if (rec) return str(rec.output) || str(rec.text) || str(rec.content);
  return '';
}

interface AgentStreamParseResult {
  items: AgentStreamItem[];
  isStructured: boolean;
}

interface AgentStreamParserState {
  items: AgentStreamItem[];
  jsonCount: number;
  idx: number;
  openAssistantDeltaIdx: number | null;
  openThinkingDeltaIdx: number | null;
}

const MAX_INCREMENTAL_STREAM_ITEMS = 2_000;

function createAgentStreamParserState(): AgentStreamParserState {
  return {
    items: [],
    jsonCount: 0,
    idx: 0,
    openAssistantDeltaIdx: null,
    openThinkingDeltaIdx: null,
  };
}

function finishAgentStreamParse(state: AgentStreamParserState): AgentStreamParseResult {
  const items = state.items.flatMap((item) => {
    if (item.kind === 'assistant') {
      const title = item.title.trim();
      return title ? [{ ...item, title }] : [];
    }
    if (item.kind === 'thinking' && item.body) {
      return [{ ...item, body: item.body.trim() }];
    }
    return [{ ...item }];
  });
  return { items, isStructured: state.jsonCount > 0 };
}

/** Parses mixed NDJSON CLI stream output from Claude, Antigravity, Kimi, Gemini, Codex, and OpenCode. */
export function parseAgentStreamEvents(rawOutput: string): AgentStreamParseResult {
  if (!rawOutput.trim()) return { items: [], isStructured: false };
  const state = createAgentStreamParserState();
  parseAgentStreamEventsInto(rawOutput, state, false);
  return finishAgentStreamParse(state);
}

function parseAgentStreamEventsInto(
  rawOutput: string,
  state: AgentStreamParserState,
  capItems: boolean,
): void {
  const lines = rawOutput.replace(/\r\n?/g, '\n').split('\n');
  const items = state.items;
  let jsonCount = state.jsonCount;
  let idx = state.idx;
  let openAssistantDeltaIdx = state.openAssistantDeltaIdx;
  let openThinkingDeltaIdx = state.openThinkingDeltaIdx;

  const closeOpenDeltas = (): void => {
    openAssistantDeltaIdx = null;
    openThinkingDeltaIdx = null;
  };

  const lastAssistantText = (): string => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i]?.kind === 'assistant') return items[i]?.title.trim() ?? '';
    }
    return '';
  };

  const pushAssistant = (text: string, isDelta: boolean): void => {
    if (!text) return;
    openThinkingDeltaIdx = null;
    if (isDelta) {
      if (openAssistantDeltaIdx !== null && items[openAssistantDeltaIdx]?.kind === 'assistant') {
        const cur = items[openAssistantDeltaIdx];
        if (cur) cur.title = `${cur.title}${text}`;
        return;
      }
      openAssistantDeltaIdx = items.length;
      items.push({ id: `asst_${String(idx++)}`, kind: 'assistant', title: text });
      return;
    }
    openAssistantDeltaIdx = null;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (lastAssistantText() === trimmed) return;
    items.push({ id: `asst_${String(idx++)}`, kind: 'assistant', title: trimmed });
  };

  const pushThinking = (text: string, isDelta: boolean): void => {
    if (!text) return;
    openAssistantDeltaIdx = null;
    if (isDelta) {
      if (openThinkingDeltaIdx !== null && items[openThinkingDeltaIdx]?.kind === 'thinking') {
        const cur = items[openThinkingDeltaIdx];
        if (cur) cur.body = `${cur.body ?? ''}${text}`.slice(0, 4_000);
        return;
      }
      openThinkingDeltaIdx = items.length;
      items.push({
        id: `think_${String(idx++)}`,
        kind: 'thinking',
        title: 'Reasoning',
        body: text.slice(0, 4_000),
      });
      return;
    }
    openThinkingDeltaIdx = null;
    const trimmed = text.trim();
    if (!trimmed) return;
    items.push({
      id: `think_${String(idx++)}`,
      kind: 'thinking',
      title: 'Reasoning',
      body: trimmed.slice(0, 4_000),
    });
  };

  for (const rawLine of lines) {
    try {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (!trimmed.startsWith('{')) {
        closeOpenDeltas();
        const isStderr = trimmed.startsWith('[stderr]');
        items.push({
          id: `raw_${String(idx++)}`,
          kind: 'raw',
          title: rawLine,
          ...(isStderr ? { meta: 'stderr' } : {}),
        });
        continue;
      }

      let rawParsed: Record<string, unknown> | null;
      try {
        rawParsed = asRec(JSON.parse(trimmed));
      } catch {
        closeOpenDeltas();
        items.push({ id: `raw_${String(idx++)}`, kind: 'raw', title: rawLine });
        continue;
      }
      if (!rawParsed) {
        closeOpenDeltas();
        items.push({ id: `raw_${String(idx++)}`, kind: 'raw', title: rawLine });
        continue;
      }

      jsonCount += 1;
      // Unwrap Claude / Anthropic `stream_event` envelopes transparently.
      const parsed =
        str(rawParsed.type) === 'stream_event' ? (asRec(rawParsed.event) ?? rawParsed) : rawParsed;
      const type = str(parsed.type);
      const role = str(parsed.role);

      // Session / init headers
      if (
        type === 'system' ||
        type === 'init' ||
        type === 'thread.started' ||
        (role === 'meta' && type === 'session.resume_hint')
      ) {
        closeOpenDeltas();
        const sid = str(parsed.session_id) || str(parsed.conversation_id) || str(parsed.thread_id);
        const model = str(parsed.model);
        const meta = [model, sid ? `session ${sid.slice(0, 10)}` : ''].filter(Boolean).join(' · ');
        if (meta) {
          items.push({
            id: `init_${String(idx++)}`,
            kind: 'init',
            title: 'Session initialized',
            meta,
          });
        }
        continue;
      }

      // Anthropic / Claude / Antigravity incremental content block deltas
      if (type === 'content_block_delta') {
        const delta = asRec(parsed.delta);
        const dType = str(delta?.type);
        if (dType === 'text_delta' || (!dType && typeof delta?.text === 'string')) {
          pushAssistant(str(delta?.text), true);
        } else if (dType === 'thinking_delta') {
          pushThinking(str(delta?.thinking) || str(delta?.text), true);
        }
        continue;
      }

      if (type === 'content_block_start') {
        const block = asRec(parsed.content_block);
        if (str(block?.type) === 'tool_use') {
          closeOpenDeltas();
          const name = str(block?.name) || 'tool';
          const toolId = str(block?.id);
          items.push({
            id: `tool_${String(idx++)}`,
            kind: 'tool_use',
            title: name,
            body: summarizeToolInput(block?.input),
            ...(toolId ? { toolId } : {}),
            toolCategory: classifyTool(name),
          });
        }
        continue;
      }

      // Claude / Kimi / Gemini / Antigravity assistant content blocks or delta messages
      if (type === 'assistant' || role === 'assistant') {
        const isDelta = parsed.delta === true;
        const msg = asRec(parsed.message);
        const content = msg?.content ?? parsed.content ?? parsed.text;
        if (typeof content === 'string') {
          pushAssistant(content, isDelta);
        } else if (Array.isArray(content)) {
          for (const part of content) {
            const block = asRec(part);
            if (!block) continue;
            const bType = str(block.type);
            if (bType === 'thinking' || bType === 'reasoning' || bType === 'think') {
              const thought = str(block.thinking) || str(block.think) || str(block.text);
              if (thought) pushThinking(thought, false);
            } else if (bType === 'tool_use' || bType === 'function_call') {
              closeOpenDeltas();
              const name = str(block.name) || 'tool';
              const toolId = str(block.id);
              items.push({
                id: `tool_${String(idx++)}`,
                kind: 'tool_use',
                title: name,
                body: summarizeToolInput(block.input ?? block.args ?? block.arguments),
                ...(toolId ? { toolId } : {}),
                toolCategory: classifyTool(name),
              });
            } else if (bType === 'text') {
              const text = str(block.text);
              if (text) pushAssistant(text, isDelta);
            }
          }
        }
        // Kimi / OpenAI-style `tool_calls` array on assistant message
        if (Array.isArray(parsed.tool_calls)) {
          for (const tc of parsed.tool_calls) {
            const call = asRec(tc);
            const fn = asRec(call?.function);
            const name = str(fn?.name) || str(call?.name);
            if (!name) continue;
            closeOpenDeltas();
            const toolId = str(call?.id);
            items.push({
              id: `tool_${String(idx++)}`,
              kind: 'tool_use',
              title: name,
              body: summarizeToolInput(fn?.arguments ?? call?.arguments ?? call?.input),
              ...(toolId ? { toolId } : {}),
              toolCategory: classifyTool(name),
            });
          }
        }
        continue;
      }

      // OpenCode / generic `text` event
      if (type === 'text') {
        const part = asRec(parsed.part);
        const text = str(part?.text) || str(parsed.text) || str(parsed.content);
        if (text) pushAssistant(text, parsed.delta === true);
        continue;
      }

      // Tool results (Claude `user` tool_result blocks, Gemini/Antigravity `tool_result`, Kimi `role: tool`)
      if (type === 'user' || type === 'tool_result' || role === 'tool') {
        closeOpenDeltas();
        const msg = asRec(parsed.message);
        const content = msg?.content ?? parsed.content;
        if (Array.isArray(content)) {
          for (const part of content) {
            const block = asRec(part);
            if (!block || str(block.type) !== 'tool_result') continue;
            const outText = extractToolResultText(block.content);
            const toolId = str(block.tool_use_id) || str(block.tool_id);
            items.push({
              id: `res_${String(idx++)}`,
              kind: 'tool_result',
              title: block.is_error === true ? 'Tool error' : 'Tool output',
              body: outText.trim().slice(0, 1_200),
              ...(toolId ? { toolId } : {}),
              isError: block.is_error === true,
            });
          }
        } else {
          const outText =
            str(parsed.output) || str(parsed.result) || extractToolResultText(content);
          const isErr = parsed.is_error === true || str(parsed.status) === 'error';
          const toolId = str(parsed.tool_id) || str(parsed.tool_use_id) || str(parsed.tool_call_id);
          if (outText.trim() || isErr) {
            items.push({
              id: `res_${String(idx++)}`,
              kind: 'tool_result',
              title: isErr ? 'Tool error' : 'Tool output',
              body: outText.trim().slice(0, 1_200),
              ...(toolId ? { toolId } : {}),
              isError: isErr,
            });
          }
        }
        continue;
      }

      // Gemini / Antigravity / OpenCode standalone `tool_use`
      if (type === 'tool_use' || type === 'tool_call') {
        closeOpenDeltas();
        const name = str(parsed.tool_name) || str(parsed.name) || 'tool';
        const toolId = str(parsed.tool_id) || str(parsed.id);
        items.push({
          id: `tool_${String(idx++)}`,
          kind: 'tool_use',
          title: name,
          body: summarizeToolInput(parsed.parameters ?? parsed.input ?? parsed.args),
          ...(toolId ? { toolId } : {}),
          toolCategory: classifyTool(name),
        });
        continue;
      }

      // Codex `item.completed` / `item.started` (command_execution, agent_message, reasoning, file_change)
      if (type === 'item.completed' || type === 'item.started') {
        closeOpenDeltas();
        const item = asRec(parsed.item);
        const iType = str(item?.type);
        if (iType === 'command_execution') {
          const cmd = str(item?.command);
          const out = str(item?.aggregated_output);
          const toolId = str(item?.id);
          items.push({
            id: `cmd_${String(idx++)}`,
            kind: 'tool_use',
            title: 'Shell',
            body: cmd || out.slice(0, 220),
            ...(toolId ? { toolId } : {}),
            toolCategory: 'shell',
            isError: typeof item?.exit_code === 'number' && item.exit_code !== 0,
          });
          if (out.trim()) {
            items.push({
              id: `cmd_res_${String(idx++)}`,
              kind: 'tool_result',
              title:
                typeof item?.exit_code === 'number' && item.exit_code !== 0
                  ? 'Command error'
                  : 'Command output',
              body: out.trim().slice(0, 1_200),
              ...(toolId ? { toolId } : {}),
              isError: typeof item?.exit_code === 'number' && item.exit_code !== 0,
            });
          }
        } else if (iType === 'agent_message') {
          const text = str(item?.text);
          if (text) pushAssistant(text, false);
        } else if (iType === 'reasoning') {
          const text = str(item?.text);
          if (text) pushThinking(text, false);
        } else if (iType === 'file_change') {
          const changes = Array.isArray(item?.changes) ? item.changes : [];
          const paths = changes
            .map((c) => str(asRec(c)?.path))
            .filter(Boolean)
            .join(', ');
          items.push({
            id: `edit_${String(idx++)}`,
            kind: 'tool_use',
            title: 'Edit',
            body: paths || 'Workspace file updated',
            toolCategory: 'edit',
          });
        }
        continue;
      }

      // Result / turn completed / usage summary (preserves final answer text!)
      if (type === 'result' || type === 'turn.completed') {
        closeOpenDeltas();
        const usage = asRec(parsed.usage) ?? asRec(parsed.stats);
        const inTok =
          typeof usage?.input_tokens === 'number'
            ? usage.input_tokens
            : typeof usage?.prompt_tokens === 'number'
              ? usage.prompt_tokens
              : 0;
        const outTok =
          typeof usage?.output_tokens === 'number'
            ? usage.output_tokens
            : typeof usage?.candidates_tokens === 'number'
              ? usage.candidates_tokens
              : 0;
        const cost = typeof parsed.total_cost_usd === 'number' ? parsed.total_cost_usd : null;
        const durationMs = typeof parsed.duration_ms === 'number' ? parsed.duration_ms : null;
        const isErr = parsed.is_error === true || str(parsed.status) === 'error';
        const resultText = str(parsed.result) || str(parsed.response) || str(parsed.text);
        const errText = isErr
          ? resultText || str(parsed.error) || str(asRec(parsed.error)?.message)
          : '';
        if (isErr && errText) {
          items.push({
            id: `err_${String(idx++)}`,
            kind: 'error',
            title: 'Agent error',
            body: errText,
            isError: true,
          });
        } else {
          // Emit the final answer text if it was not already emitted as the last assistant reply!
          if (resultText.trim()) {
            pushAssistant(resultText, false);
          }
          const parts = [
            inTok || outTok ? `${String(inTok)} in / ${String(outTok)} out tok` : '',
            cost !== null && cost > 0 ? `$${cost.toFixed(4)}` : '',
            durationMs !== null && durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : '',
          ].filter(Boolean);
          if (parts.length > 0) {
            items.push({
              id: `usage_${String(idx++)}`,
              kind: 'usage',
              title: 'Turn complete',
              meta: parts.join(' · '),
            });
          }
        }
        continue;
      }

      // Errors / rate limits
      if (type === 'error' || type === 'rate_limit_event') {
        closeOpenDeltas();
        const detail =
          str(parsed.message) || str(asRec(parsed.error)?.message) || trimmed.slice(0, 240);
        items.push({
          id: `err_${String(idx++)}`,
          kind: 'error',
          title: type === 'rate_limit_event' ? 'Rate limit event' : 'Error',
          body: detail,
          isError: true,
        });
        continue;
      }
    } finally {
      if (capItems && items.length > MAX_INCREMENTAL_STREAM_ITEMS) {
        const removed = items.length - MAX_INCREMENTAL_STREAM_ITEMS;
        items.splice(0, removed);
        if (openAssistantDeltaIdx !== null) {
          openAssistantDeltaIdx -= removed;
          if (openAssistantDeltaIdx < 0) openAssistantDeltaIdx = null;
        }
        if (openThinkingDeltaIdx !== null) {
          openThinkingDeltaIdx -= removed;
          if (openThinkingDeltaIdx < 0) openThinkingDeltaIdx = null;
        }
      }
      state.jsonCount = jsonCount;
      state.idx = idx;
      state.openAssistantDeltaIdx = openAssistantDeltaIdx;
      state.openThinkingDeltaIdx = openThinkingDeltaIdx;
    }
  }
}

function cloneAgentStreamParserState(state: AgentStreamParserState): AgentStreamParserState {
  return {
    ...state,
    items: state.items.map((item) => ({ ...item })),
  };
}

/** Incrementally parses coordinator tails without dropping a complete final line. */
export function createAgentStreamIncrementalParser(): (
  rawOutput: string,
) => AgentStreamParseResult {
  let previousOutput = '';
  let parsedOffset = 0;
  let state = createAgentStreamParserState();

  return (rawOutput) => {
    if (!rawOutput.startsWith(previousOutput) || parsedOffset > rawOutput.length) {
      parsedOffset = 0;
      state = createAgentStreamParserState();
    }

    const lastNewline = Math.max(rawOutput.lastIndexOf('\n'), rawOutput.lastIndexOf('\r'));
    const safeEnd = lastNewline + 1;
    if (safeEnd > parsedOffset) {
      parseAgentStreamEventsInto(rawOutput.slice(parsedOffset, safeEnd), state, true);
      parsedOffset = safeEnd;
    }
    previousOutput = rawOutput;

    const trailing = rawOutput.slice(parsedOffset);
    const trimmedTrailing = trailing.trim();
    if (!trimmedTrailing) return finishAgentStreamParse(state);

    let parseTrailing = !trimmedTrailing.startsWith('{');
    if (!parseTrailing) {
      try {
        JSON.parse(trimmedTrailing);
        parseTrailing = true;
      } catch {
        parseTrailing = false;
      }
    }
    if (!parseTrailing) return finishAgentStreamParse(state);

    const nextState = cloneAgentStreamParserState(state);
    parseAgentStreamEventsInto(trailing, nextState, true);
    return finishAgentStreamParse(nextState);
  };
}
