import { homedir } from 'node:os';
import { join } from 'node:path';
import { findBinaryOnPath } from './process.js';
import type {
  CliAgentAdapter,
  CliAgentId,
  CliWorkerParsed,
  CliWorkerRequest,
  CliWorkerUsage,
} from '../../../../shared/ipc/cli.js';

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function addUsage(
  acc: CliWorkerUsage | undefined,
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0,
): CliWorkerUsage | undefined {
  if (inputTokens === 0 && outputTokens === 0 && cachedTokens === 0) return acc;
  return {
    inputTokens: (acc?.inputTokens ?? 0) + inputTokens,
    outputTokens: (acc?.outputTokens ?? 0) + outputTokens,
    cachedTokens: (acc?.cachedTokens ?? 0) + cachedTokens,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function forEachJsonLine(
  stdout: string,
  onEvent: (event: Record<string, unknown>) => void,
): void {
  let start = 0;
  const len = stdout.length;
  while (start < len) {
    const nl = stdout.indexOf('\n', start);
    const end = nl === -1 ? len : nl;
    let left = start;
    let right = end;
    while (left < right && stdout.charCodeAt(left) <= 32) left += 1;
    while (right > left && stdout.charCodeAt(right - 1) <= 32) right -= 1;
    if (left < right && stdout.charCodeAt(left) === 123 /* '{' */) {
      try {
        const obj = asRecord(JSON.parse(stdout.slice(left, right)));
        if (obj) onEvent(obj);
      } catch {
        // Ignore non-JSON banner or progress lines emitted by CLIs.
      }
    }
    if (nl === -1) break;
    start = nl + 1;
  }
}

function extractTextFromBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      const block = asRecord(part);
      if (!block) return '';
      if (block.type === 'thinking' || block.type === 'think' || block.type === 'reasoning') return '';
      if (typeof block.text === 'string') return block.text;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/** Collects streamed assistant text cleanly, concatenating delta chunks without bogus newlines. */
class StreamTextAccumulator {
  private readonly blocks: string[] = [];
  private deltaBuf = '';

  push(chunk: string, isDelta: boolean): void {
    if (!chunk) return;
    if (isDelta) {
      this.deltaBuf += chunk;
      return;
    }
    this.flushDelta();
    const trimmed = chunk.trim();
    if (!trimmed) return;
    if (this.blocks.at(-1)?.trim() === trimmed) return;
    this.blocks.push(trimmed);
  }

  private flushDelta(): void {
    const trimmed = this.deltaBuf.trim();
    this.deltaBuf = '';
    if (!trimmed) return;
    if (this.blocks.at(-1)?.trim() === trimmed) return;
    this.blocks.push(trimmed);
  }

  toString(): string {
    this.flushDelta();
    return this.blocks.join('\n\n').trim();
  }
}

function withSession(
  text: string,
  sessionId: string | undefined,
  usage?: CliWorkerUsage,
): CliWorkerParsed {
  return {
    text: text.trim(),
    ...(sessionId ? { sessionId } : {}),
    ...(usage ? { usage } : {}),
  };
}

export const KIMI_CLI_ADAPTER: CliAgentAdapter = {
  id: 'kimi',
  label: 'Kimi Code',
  binary: 'kimi',
  authHint: 'Run `kimi login` in Terminal.',
  supportsEffort: false,
  models: [
    { id: '', label: 'CLI default' },
    { id: 'kimi-code', label: 'Kimi Code', tag: 'Default' },
    { id: 'kimi-k2.5', label: 'Kimi K2.5', tag: 'Flagship' },
    { id: 'kimi-k2-thinking', label: 'Kimi K2 Thinking', tag: 'Reasoning' },
  ],
  findExecutable: () => findBinaryOnPath('kimi', [join(homedir(), '.kimi-code', 'bin')]),
  buildWorkerArgs: (req: CliWorkerRequest): string[] => {
    // Kimi Code v2.8+ forbids combining `--prompt` with `--yolo`, `--auto`, or `--plan`.
    // Non-interactive `--prompt` mode already runs headless and streams structured NDJSON.
    return [
      '--prompt', req.prompt,
      '--output-format', 'stream-json',
      ...(req.model ? ['--model', req.model] : []),
      ...(req.sessionId ? ['--session', req.sessionId] : []),
    ];
  },
  parseWorkerStdout: (stdout: string): CliWorkerParsed => {
    let sessionId: string | undefined;
    const chunks: string[] = [];
    forEachJsonLine(stdout, (event) => {
      if (event.role === 'meta' && event.type === 'session.resume_hint' && typeof event.session_id === 'string') {
        sessionId = event.session_id;
      }
      if (event.role === 'assistant') {
        const text = extractTextFromBlocks(event.content);
        if (text) chunks.push(text);
      }
    });
    return withSession(chunks.join('\n') || stdout, sessionId);
  },
};

export const CLAUDE_CLI_ADAPTER: CliAgentAdapter = {
  id: 'claude',
  label: 'Claude Code',
  binary: 'claude',
  authHint: 'Run `claude login` in Terminal.',
  supportsEffort: true,
  models: [
    { id: '', label: 'CLI default' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tag: 'Flagship' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', tag: 'Balanced' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', tag: 'Fast' },
  ],
  supportsAcp: true,
  findExecutable: () => findBinaryOnPath('claude', [join(homedir(), '.claude', 'local')]),
  findAcpExecutable: () => findBinaryOnPath('claude-code-acp'),
  acpArgs: () => [],
  buildWorkerArgs: (req: CliWorkerRequest): string[] => {
    const perm = req.permissionMode ?? 'workspace-write';
    const permFlags =
      perm === 'read-only'
        ? ['--permission-mode', 'plan']
        : perm === 'ask'
          ? ['--permission-mode', 'default']
          : perm === 'full-access'
            ? ['--dangerously-skip-permissions']
            : ['--permission-mode', 'acceptEdits'];
    return [
      '-p', req.prompt,
      '--output-format', 'stream-json',
      '--verbose',
      ...permFlags,
      ...(req.model ? ['--model', req.model] : []),
      ...(req.effort && req.effort !== 'default' ? ['--effort', req.effort] : []),
      ...(req.sessionId ? ['--resume', req.sessionId] : []),
    ];
  },
  parseWorkerStdout: (stdout: string): CliWorkerParsed => {
    let sessionId: string | undefined;
    let finalResult = '';
    let usage: CliWorkerUsage | undefined;
    const acc = new StreamTextAccumulator();
    forEachJsonLine(stdout, (rawEvent) => {
      const event =
        rawEvent.type === 'stream_event' ? (asRecord(rawEvent.event) ?? rawEvent) : rawEvent;
      if (typeof rawEvent.session_id === 'string' && rawEvent.session_id) {
        sessionId = rawEvent.session_id;
      } else if (typeof event.session_id === 'string' && event.session_id) {
        sessionId = event.session_id;
      }
      if (event.type === 'content_block_delta') {
        const delta = asRecord(event.delta);
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          acc.push(delta.text, true);
        }
      }
      if (event.type === 'result') {
        if (typeof event.result === 'string' && event.result.trim()) finalResult = event.result;
        else if (typeof event.response === 'string' && event.response.trim()) finalResult = event.response;
        const u = asRecord(event.usage);
        if (u) {
          usage = addUsage(
            undefined,
            num(u.input_tokens),
            num(u.output_tokens),
            num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
          );
        }
      }
      if (event.type === 'assistant') {
        const msg = asRecord(event.message);
        const text = extractTextFromBlocks(msg?.content ?? event.content);
        if (text) acc.push(text, event.delta === true);
        if (!usage) {
          const u = asRecord(msg?.usage);
          if (u) {
            usage = addUsage(
              usage,
              num(u.input_tokens),
              num(u.output_tokens),
              num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
            );
          }
        }
      }
    });
    const streamed = acc.toString();
    return withSession(finalResult || streamed || stdout, sessionId, usage);
  },
};

export const CODEX_CLI_ADAPTER: CliAgentAdapter = {
  id: 'codex',
  label: 'OpenAI Codex',
  binary: 'codex',
  authHint: 'Run `codex login` in Terminal.',
  supportsEffort: true,
  models: [
    { id: '', label: 'CLI default' },
    { id: 'gpt-5.4', label: 'GPT-5.4', tag: 'Flagship' },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', tag: 'Coding' },
    { id: 'o3', label: 'o3', tag: 'Reasoning' },
  ],
  findExecutable: () => findBinaryOnPath('codex'),
  buildWorkerArgs: (req: CliWorkerRequest): string[] => {
    const perm = req.permissionMode ?? 'workspace-write';
    const permFlags =
      perm === 'read-only'
        ? ['--sandbox', 'read-only']
        : perm === 'ask'
          ? ['--sandbox', 'workspace-write']
          : perm === 'full-access'
            ? ['--dangerously-bypass-approvals-and-sandbox']
            : ['--full-auto'];
    const effortArgs = req.effort && req.effort !== 'default'
      ? ['-c', `model_reasoning_effort="${req.effort}"`]
      : [];
    if (req.sessionId) {
      return [
        'exec', 'resume', req.sessionId,
        '--json',
        ...permFlags,
        ...(req.model ? ['-m', req.model] : []),
        ...effortArgs,
        req.prompt,
      ];
    }
    return [
      'exec',
      '--json',
      ...permFlags,
      '-C', req.cwd,
      ...(req.model ? ['-m', req.model] : []),
      ...effortArgs,
      req.prompt,
    ];
  },
  parseWorkerStdout: (stdout: string): CliWorkerParsed => {
    let sessionId: string | undefined;
    let usage: CliWorkerUsage | undefined;
    const parts: string[] = [];
    forEachJsonLine(stdout, (event) => {
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
        sessionId = event.thread_id;
      }
      if (event.type === 'turn.completed') {
        const u = asRecord(event.usage);
        if (u) {
          usage = addUsage(
            usage,
            num(u.input_tokens),
            num(u.output_tokens),
            num(u.cached_input_tokens),
          );
        }
      }
      if (event.type === 'item.completed') {
        const item = asRecord(event.item);
        if (item?.type === 'agent_message' && typeof item.text === 'string') {
          parts.push(item.text);
        }
      }
    });
    return withSession(parts.join('\n') || stdout, sessionId, usage);
  },
};

export const GEMINI_CLI_ADAPTER: CliAgentAdapter = {
  id: 'gemini',
  label: 'Gemini CLI',
  binary: 'gemini',
  authHint: 'Run `gemini` in Terminal to sign in.',
  supportsEffort: false,
  models: [
    { id: '', label: 'CLI default' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', tag: 'Fast' },
    { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro', tag: 'Deep' },
    { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', tag: 'Balanced' },
  ],
  findExecutable: () => findBinaryOnPath('gemini'),
  buildWorkerArgs: (req: CliWorkerRequest): string[] => {
    const perm = req.permissionMode ?? 'workspace-write';
    const permFlags =
      perm === 'read-only'
        ? ['--approval-mode', 'plan']
        : perm === 'ask'
          ? ['--approval-mode', 'default']
          : perm === 'workspace-write'
            ? ['--approval-mode', 'auto_edit']
            : ['--yolo'];
    return [
      '-p', req.prompt,
      '--output-format', 'stream-json',
      ...permFlags,
      ...(req.model ? ['-m', req.model] : []),
      ...(req.sessionId ? ['--resume', req.sessionId] : []),
    ];
  },
  parseWorkerStdout: (stdout: string): CliWorkerParsed => {
    let sessionId: string | undefined;
    let finalResult = '';
    let usage: CliWorkerUsage | undefined;
    const acc = new StreamTextAccumulator();
    forEachJsonLine(stdout, (event) => {
      if (typeof event.session_id === 'string' && event.session_id) {
        sessionId = event.session_id;
      }
      if (event.type === 'message' && event.role === 'assistant') {
        const text = extractTextFromBlocks(event.content);
        if (text) acc.push(text, event.delta === true);
      }
      if (event.type === 'result') {
        if (typeof event.response === 'string' && event.response.trim()) finalResult = event.response;
        else if (typeof event.result === 'string' && event.result.trim()) finalResult = event.result;
        const stats = asRecord(event.stats);
        if (stats) {
          usage = addUsage(
            usage,
            num(stats.input_tokens ?? stats.prompt_tokens),
            num(stats.output_tokens ?? stats.candidates_tokens),
            num(stats.cached ?? stats.cached_tokens),
          );
        }
      }
      const meta = asRecord(event.usageMetadata);
      if (meta) {
        usage = addUsage(
          undefined,
          num(meta.promptTokenCount),
          num(meta.candidatesTokenCount),
          num(meta.cachedContentTokenCount),
        );
      }
    });
    const streamed = acc.toString();
    return withSession(streamed || finalResult || stdout, sessionId, usage);
  },
};

export const OPENCODE_CLI_ADAPTER: CliAgentAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  binary: 'opencode',
  authHint: 'Run `opencode auth login` in Terminal.',
  supportsEffort: false,
  models: [
    { id: '', label: 'CLI default' },
    { id: 'anthropic/claude-opus-5-5', label: 'Claude Opus 5.5', tag: 'Anthropic' },
    { id: 'openai/gpt-5.4', label: 'GPT-5.4', tag: 'OpenAI' },
    { id: 'google/gemini-3.5-pro', label: 'Gemini 3.5 Pro', tag: 'Google' },
  ],
  supportsAcp: true,
  findExecutable: () => findBinaryOnPath('opencode', [join(homedir(), '.opencode', 'bin')]),
  acpArgs: () => ['acp'],
  buildWorkerArgs: (req: CliWorkerRequest): string[] => [
    'run',
    '--format', 'json',
    ...(req.model ? ['--model', req.model] : []),
    ...(req.sessionId ? ['--session', req.sessionId] : []),
    req.prompt,
  ],
  parseWorkerStdout: (stdout: string): CliWorkerParsed => {
    let sessionId: string | undefined;
    const parts: string[] = [];
    forEachJsonLine(stdout, (event) => {
      if (typeof event.sessionID === 'string' && event.sessionID) {
        sessionId = event.sessionID;
      } else if (typeof event.session_id === 'string' && event.session_id) {
        sessionId = event.session_id;
      }
      const part = asRecord(event.part);
      if (event.type === 'text' && typeof part?.text === 'string') {
        parts.push(part.text);
      } else if (typeof event.text === 'string') {
        parts.push(event.text);
      }
    });
    return withSession(parts.join('\n') || stdout, sessionId);
  },
};

export const ANTIGRAVITY_CLI_ADAPTER: CliAgentAdapter = {
  id: 'antigravity',
  label: 'Antigravity',
  binary: 'agy',
  authHint: 'Sign in with Google under Settings → Accounts → Antigravity (or run `agy` in Terminal).',
  supportsEffort: true,
  models: [
    { id: '', label: 'CLI default' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tag: 'Flagship' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', tag: 'Balanced' },
    { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro', tag: 'Deep' },
    { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', tag: 'Fast' },
  ],
  supportsAcp: true,
  findExecutable: () => findBinaryOnPath('agy', [join(homedir(), '.local', 'bin')]),
  acpArgs: () => ['acp'],
  buildWorkerArgs: (req: CliWorkerRequest): string[] => {
    const perm = req.permissionMode ?? 'workspace-write';
    const permFlags =
      perm === 'read-only'
        ? ['--mode', 'plan', '--sandbox']
        : perm === 'ask'
          ? ['--mode', 'accept-edits', '--sandbox']
          : perm === 'full-access'
            ? ['--mode', 'auto', '--dangerously-skip-permissions']
            : ['--mode', 'accept-edits'];
    return [
      '-p', req.prompt,
      '--output-format', 'stream-json',
      ...permFlags,
      ...(req.model ? ['--model', req.model] : []),
      ...(req.effort && req.effort !== 'default' ? ['--effort', req.effort] : []),
      ...(req.sessionId ? ['--resume', req.sessionId] : []),
    ];
  },
  parseWorkerStdout: (stdout: string): CliWorkerParsed => {
    let sessionId: string | undefined;
    let finalResult = '';
    let usage: CliWorkerUsage | undefined;
    const acc = new StreamTextAccumulator();
    forEachJsonLine(stdout, (rawEvent) => {
      const event =
        rawEvent.type === 'stream_event' ? (asRecord(rawEvent.event) ?? rawEvent) : rawEvent;
      if (typeof rawEvent.conversation_id === 'string' && rawEvent.conversation_id) {
        sessionId = rawEvent.conversation_id;
      } else if (typeof rawEvent.session_id === 'string' && rawEvent.session_id) {
        sessionId = rawEvent.session_id;
      } else if (typeof event.conversation_id === 'string' && event.conversation_id) {
        sessionId = event.conversation_id;
      } else if (typeof event.session_id === 'string' && event.session_id) {
        sessionId = event.session_id;
      }
      if (event.type === 'content_block_delta') {
        const delta = asRecord(event.delta);
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          acc.push(delta.text, true);
        }
      }
      if (event.type === 'result' || typeof event.status === 'string') {
        if (typeof event.result === 'string' && event.result.trim()) finalResult = event.result;
        else if (typeof event.response === 'string' && event.response.trim()) finalResult = event.response;
        const u = asRecord(event.usage ?? event.stats);
        if (u) {
          usage = addUsage(
            undefined,
            num(u.input_tokens ?? u.prompt_tokens),
            num(u.output_tokens ?? u.candidates_tokens),
            num(u.cache_read_input_tokens ?? u.cached_tokens ?? u.cached),
          );
        }
      }
      if (
        event.type === 'assistant' ||
        (event.type === 'message' && event.role === 'assistant') ||
        event.type === 'text'
      ) {
        const msg = asRecord(event.message);
        const text = extractTextFromBlocks(msg?.content ?? event.content ?? event.text);
        if (text) acc.push(text, event.delta === true);
      }
    });
    const streamed = acc.toString();
    return withSession(finalResult || streamed || stdout, sessionId, usage);
  },
};

export const CLI_ADAPTERS: Record<CliAgentId, CliAgentAdapter> = {
  kimi: KIMI_CLI_ADAPTER,
  claude: CLAUDE_CLI_ADAPTER,
  antigravity: ANTIGRAVITY_CLI_ADAPTER,
  codex: CODEX_CLI_ADAPTER,
  gemini: GEMINI_CLI_ADAPTER,
  opencode: OPENCODE_CLI_ADAPTER,
};
