import type { AiChatRequest, AiChatResponse, AiToolCall } from '../../../../shared/ipc/ai.js';

export type LocalRuntimeKind = 'ollama' | 'lmstudio' | 'mlx' | 'custom';

export interface LocalProviderEndpoint {
  kind: LocalRuntimeKind;
  label: string;
  baseUrl: string;
  probePath: string;
}

export interface LocalModelInfo {
  id: string;
  runtime: LocalRuntimeKind;
  baseUrl: string;
  isEmbedding: boolean;
}

export interface LocalDiscoveredRuntime {
  kind: LocalRuntimeKind;
  label: string;
  baseUrl: string;
  reachable: boolean;
  models: LocalModelInfo[];
}

export interface LocalChatParams {
  baseUrl: string;
  request: Omit<AiChatRequest, 'provider'>;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface LocalEmbedParams {
  baseUrl: string;
  model: string;
  inputs: readonly string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export const DEFAULT_LOCAL_ENDPOINTS: readonly LocalProviderEndpoint[] = [
  { kind: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', probePath: '/api/tags' },
  { kind: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', probePath: '/v1/models' },
  { kind: 'mlx', label: 'Apple MLX Server', baseUrl: 'http://127.0.0.1:8080', probePath: '/v1/models' },
] as const;

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const EMBEDDING_MODEL_RE = /(?:^|[-_/:])(embed|embedding|nomic-embed|mxbai-embed|bge-|e5-|gte-|snowflake-arctic-embed)/i;
const MAX_PENDING_SSE_BYTES = 2 * 1024 * 1024;
const MAX_CHAT_TEXT_CHARS = 2_000_000;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseToolArgs(raw: string): JsonRecord {
  if (!raw.trim()) return {};
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * Strictly validates that a local provider URL targets loopback (`127.0.0.1`, `localhost`, or `[::1]`)
 * over HTTP/HTTPS with no embedded credentials, preventing SSRF to LAN/cloud metadata endpoints.
 */
export function assertLocalhostUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid local provider URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Local provider URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Local provider URL must not contain credentials.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_LOCAL_HOSTS.has(host)) {
    throw new Error(`Refused non-localhost local provider host "${host}". Only 127.0.0.1, localhost, and [::1] are allowed.`);
  }
  return parsed;
}

export function isEmbeddingModelId(modelId: string): boolean {
  return EMBEDDING_MODEL_RE.test(modelId);
}

function joinLocalEndpoint(baseUrl: string, path: string): string {
  const base = assertLocalhostUrl(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base.origin}${basePath}${suffix}`;
}

function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSignal;
  return AbortSignal.any([signal, timeoutSignal]);
}

function readDiscoveredModelIds(kind: LocalRuntimeKind, payload: unknown): string[] {
  const rec = asRecord(payload);
  if (kind === 'ollama' && Array.isArray(rec.models)) {
    return rec.models
      .map((entry) => {
        const item = asRecord(entry);
        return asString(item.name) || asString(item.model);
      })
      .filter(Boolean);
  }
  return asArray(rec.data)
    .map((entry) => asString(asRecord(entry).id))
    .filter(Boolean);
}

/**
 * Probes local Ollama, LM Studio, and Apple MLX endpoints concurrently with a tight timeout.
 * Never throws on unreachable runtimes; returns reachable status and discovered chat/embedding models.
 */
export async function discoverLocalProviders(options?: {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  endpoints?: readonly LocalProviderEndpoint[];
}): Promise<LocalDiscoveredRuntime[]> {
  const timeoutMs = options?.timeoutMs ?? 800;
  const fetchFn = options?.fetchFn ?? fetch;
  const endpoints = options?.endpoints ?? DEFAULT_LOCAL_ENDPOINTS;

  return Promise.all(
    endpoints.map(async (endpoint): Promise<LocalDiscoveredRuntime> => {
      try {
        const url = joinLocalEndpoint(endpoint.baseUrl, endpoint.probePath);
        const res = await fetchFn(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          return {
            kind: endpoint.kind,
            label: endpoint.label,
            baseUrl: endpoint.baseUrl,
            reachable: false,
            models: [],
          };
        }
        const json: unknown = await res.json();
        const ids = [...new Set(readDiscoveredModelIds(endpoint.kind, json))];
        return {
          kind: endpoint.kind,
          label: endpoint.label,
          baseUrl: endpoint.baseUrl,
          reachable: true,
          models: ids.map((id) => ({
            id,
            runtime: endpoint.kind,
            baseUrl: endpoint.baseUrl,
            isEmbedding: isEmbeddingModelId(id),
          })),
        };
      } catch {
        return {
          kind: endpoint.kind,
          label: endpoint.label,
          baseUrl: endpoint.baseUrl,
          reachable: false,
          models: [],
        };
      }
    }),
  );
}

export function extendLocalHistory(
  history: readonly unknown[],
  input: AiChatRequest['input'],
): unknown[] {
  return [
    ...history,
    ...('text' in input
      ? [{ role: 'user', content: input.text }]
      : input.results.map((result) => ({
          role: 'tool',
          tool_call_id: result.id,
          content: result.content,
        }))),
  ];
}

function readOpenAiChatResponse(json: unknown, history: readonly unknown[]): AiChatResponse {
  const choice = asRecord(asArray(asRecord(json).choices)[0]);
  const message = asRecord(choice.message);
  const rawCalls = asArray(message.tool_calls).map(asRecord);
  const calls: AiToolCall[] = rawCalls.map((call, idx) => {
    const fn = asRecord(call.function);
    return {
      id: asString(call.id) || `local_call_${String(idx)}`,
      name: asString(fn.name),
      input:
        typeof fn.arguments === 'string'
          ? parseToolArgs(fn.arguments)
          : asRecord(fn.arguments),
    };
  });
  const reason = asString(choice.finish_reason);
  const refusal = asString(message.refusal);
  return {
    history: [
      ...history,
      {
        role: 'assistant',
        content: message.content ?? null,
        ...(rawCalls.length > 0 ? { tool_calls: rawCalls } : {}),
      },
    ],
    text: refusal || asString(message.content),
    calls,
    stop:
      calls.length > 0
        ? 'tools'
        : refusal || reason === 'content_filter'
          ? 'refusal'
          : reason === 'length'
            ? 'limit'
            : 'end',
  };
}

/**
 * Executes a streaming OpenAI-compatible `/v1/chat/completions` turn against a localhost runtime
 * (Ollama, LM Studio, or Apple MLX Server), supporting incremental SSE deltas and tool calls.
 */
export async function chatLocal(params: LocalChatParams): Promise<AiChatResponse> {
  const url = joinLocalEndpoint(params.baseUrl, '/v1/chat/completions');
  const fetchFn = params.fetchFn ?? fetch;
  const timeoutMs = params.timeoutMs ?? 120_000;
  const history = extendLocalHistory(params.request.history, params.request.input);

  const payload: Record<string, unknown> = {
    model: params.request.model,
    messages: [
      ...(params.request.system ? [{ role: 'system', content: params.request.system }] : []),
      ...history,
    ],
    stream: true,
    ...(params.request.tools.length > 0
      ? {
          tools: params.request.tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
        }
      : {}),
  };

  const response = await fetchFn(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream, application/json',
    },
    body: JSON.stringify(payload),
    signal: combineSignals(timeoutMs, params.signal),
  });

  if (!response.ok) {
    const errText = (await response.text().catch(() => '')).slice(0, 400);
    throw new Error(`Local model request failed (${String(response.status)}): ${errText || 'unknown error'}`);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || !response.body) {
    const json: unknown = await response.json();
    const parsed = readOpenAiChatResponse(json, history);
    if (parsed.text) params.onDelta?.(parsed.text);
    return parsed;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let text = '';
  let finishReason = '';
  let done = false;
  const toolSlots = new Map<number, { id: string; name: string; arguments: string }>();

  const handleSseLine = (rawLine: string): void => {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const choice = asRecord(asArray(asRecord(parsed).choices)[0]);
    const reason = asString(choice.finish_reason);
    if (reason) finishReason = reason;
    const delta = asRecord(choice.delta);
    const piece = asString(delta.content);
    if (piece) {
      if (text.length < MAX_CHAT_TEXT_CHARS) {
        const bounded = piece.slice(0, MAX_CHAT_TEXT_CHARS - text.length);
        text += bounded;
        params.onDelta?.(bounded);
      }
    }
    for (const rawTc of asArray(delta.tool_calls)) {
      const tc = asRecord(rawTc);
      const index = typeof tc.index === 'number' && Number.isInteger(tc.index) ? tc.index : toolSlots.size;
      const slot = toolSlots.get(index) ?? { id: '', name: '', arguments: '' };
      const id = asString(tc.id);
      if (id) slot.id = id;
      const fn = asRecord(tc.function);
      const name = asString(fn.name);
      if (name) slot.name += name;
      const argsPart = asString(fn.arguments);
      if (argsPart && slot.arguments.length < 256_000) {
        slot.arguments += argsPart;
      }
      toolSlots.set(index, slot);
    }
  };

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        done = true;
        break;
      }
      pending += decoder.decode(chunk.value, { stream: true });
      if (pending.length > MAX_PENDING_SSE_BYTES) {
        throw new Error('Local SSE stream exceeded 2 MB frame buffer limit.');
      }
      let nl = pending.indexOf('\n');
      while (nl !== -1) {
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        handleSseLine(line);
        nl = pending.indexOf('\n');
      }
    }
    pending += decoder.decode();
    if (pending.trim()) handleSseLine(pending);
  } finally {
    if (!done) {
      void reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }

  const orderedSlots = [...toolSlots.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, slot], idx) => ({
      id: slot.id || `local_call_${String(idx)}`,
      name: slot.name,
      arguments: slot.arguments,
    }))
    .filter((slot) => slot.name.length > 0);

  const calls: AiToolCall[] = orderedSlots.map((slot) => ({
    id: slot.id,
    name: slot.name,
    input: parseToolArgs(slot.arguments),
  }));

  const rawToolCalls = orderedSlots.map((slot) => ({
    id: slot.id,
    type: 'function',
    function: { name: slot.name, arguments: slot.arguments },
  }));

  return {
    history: [
      ...history,
      {
        role: 'assistant',
        content: text || null,
        ...(rawToolCalls.length > 0 ? { tool_calls: rawToolCalls } : {}),
      },
    ],
    text,
    calls,
    stop:
      calls.length > 0
        ? 'tools'
        : finishReason === 'content_filter'
          ? 'refusal'
          : finishReason === 'length'
            ? 'limit'
            : 'end',
  };
}

/**
 * Computes dense embeddings via a localhost OpenAI-compatible `/v1/embeddings` endpoint
 * (falling back to Ollama `/api/embed` when `/v1/embeddings` returns 404).
 */
export async function embedLocal(params: LocalEmbedParams): Promise<Float32Array[]> {
  if (params.inputs.length === 0) return [];
  const fetchFn = params.fetchFn ?? fetch;
  const timeoutMs = params.timeoutMs ?? 30_000;
  const signal = combineSignals(timeoutMs, params.signal);

  const openAiUrl = joinLocalEndpoint(params.baseUrl, '/v1/embeddings');
  const res = await fetchFn(openAiUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: params.model, input: [...params.inputs] }),
    signal,
  });

  if (res.status === 404) {
    const ollamaUrl = joinLocalEndpoint(params.baseUrl, '/api/embed');
    const ollamaRes = await fetchFn(ollamaUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: params.model, input: [...params.inputs] }),
      signal,
    });
    if (!ollamaRes.ok) {
      throw new Error(`Local embedding request failed (${String(ollamaRes.status)}).`);
    }
    const ollamaJson = asRecord(await ollamaRes.json());
    return asArray(ollamaJson.embeddings).map((vec) => {
      const nums = asArray(vec).filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
      return Float32Array.from(nums);
    });
  }

  if (!res.ok) {
    throw new Error(`Local embedding request failed (${String(res.status)}).`);
  }
  const json = asRecord(await res.json());
  return asArray(json.data)
    .map(asRecord)
    .sort((a, b) => (typeof a.index === 'number' ? a.index : 0) - (typeof b.index === 'number' ? b.index : 0))
    .map((entry) => {
      const nums = asArray(entry.embedding).filter(
        (n): n is number => typeof n === 'number' && Number.isFinite(n),
      );
      return Float32Array.from(nums);
    });
}
