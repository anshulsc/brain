import type { AiChatRequest, AiChatResponse, AiProvider, AiSearch, AiToolCall, GeminiVoice } from '../../../../shared/ipc/ai.js';

/**
 * One adapter per HTTP provider, as pure functions: build the request, read the
 * response. No Electron and no network in here, so all three are unit-tested.
 *
 * Plain HTTP rather than three vendor SDKs: the main process is not bundled, so each
 * SDK would have to ship inside the app, and the surface used is one endpoint apiece.
 */
export interface HttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

interface Adapter {
  /** `history` already includes the new input. */
  chat: (key: string, request: AiChatRequest, history: unknown[]) => HttpRequest;
  read: (json: unknown, history: unknown[]) => AiChatResponse;
  models: (key: string) => HttpRequest;
  readModels: (json: unknown) => string[];
  extend: (history: unknown[], input: AiChatRequest['input']) => unknown[];
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function parseArguments(value: unknown): Json {
  if (typeof value !== 'string') return obj(value);
  try {
    return obj(JSON.parse(value));
  } catch {
    return {};
  }
}

/* ── Anthropic: POST /v1/messages ─────────────────────────────────────────── */

// Models that can decline on policy grounds and accept a server-side fallback, which
// re-runs a declined request on another model inside the same call.
const ANTHROPIC_FALLBACK = /^claude-(opus-5|opus-5-5|sonnet-5-5|fable-5-1|fable-5-2)$/;
const ANTHROPIC_HEADERS = { 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };

const anthropic: Adapter = {
  extend: (history, input) => [
    ...history,
    'text' in input
      ? { role: 'user', content: input.text }
      : {
          role: 'user',
          content: input.results.map((result) => ({
            type: 'tool_result',
            tool_use_id: result.id,
            content: result.content,
            ...(result.isError ? { is_error: true } : {}),
          })),
        },
  ],
  chat: (key, request, history) => {
    const fallback = ANTHROPIC_FALLBACK.test(request.model);
    return {
      url: 'https://api.anthropic.com/v1/messages',
      method: 'POST',
      headers: {
        ...ANTHROPIC_HEADERS,
        'x-api-key': key,
        ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
      },
      body: JSON.stringify({
        model: request.model,
        max_tokens: 16000,
        system: request.system,
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        })),
        messages: history,
        ...(request.thinking !== 'default' ? { output_config: { effort: request.thinking } } : {}),
        ...(fallback ? { fallbacks: 'default' } : {}),
      }),
    };
  },
  read: (json, history) => {
    const body = obj(json);
    const content = list(body.content).map(obj);
    const calls: AiToolCall[] = content
      .filter((block) => block.type === 'tool_use')
      .map((block) => ({ id: str(block.id), name: str(block.name), input: obj(block.input) }));
    const reason = str(body.stop_reason);
    return {
      // Replayed whole: thinking and fallback blocks are only valid unmodified.
      history: content.length > 0 ? [...history, { role: 'assistant', content }] : history,
      text: content
        .filter((block) => block.type === 'text')
        .map((block) => str(block.text))
        .join('\n\n'),
      calls,
      stop:
        reason === 'tool_use'
          ? 'tools'
          : reason === 'max_tokens'
            ? 'limit'
            : reason === 'refusal'
              ? 'refusal'
              : 'end',
    };
  },
  models: (key) => ({
    url: 'https://api.anthropic.com/v1/models?limit=1000',
    method: 'GET',
    headers: { ...ANTHROPIC_HEADERS, 'x-api-key': key },
  }),
  readModels: (json) => list(obj(json).data).map((model) => str(obj(model).id)),
};

/* ── OpenAI: POST /v1/chat/completions ────────────────────────────────────── */

const OPENAI_NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|realtime|moderation|transcribe|babbage|davinci|sora/;

const openai: Adapter = {
  extend: (history, input) => [
    ...history,
    ...('text' in input
      ? [{ role: 'user', content: input.text }]
      : input.results.map((result) => ({
          role: 'tool',
          tool_call_id: result.id,
          content: result.content,
        }))),
  ],
  chat: (key, request, history) => ({
    url: 'https://api.openai.com/v1/chat/completions',
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: request.model,
      messages: [{ role: 'system', content: request.system }, ...history],
      tools: request.tools.map((tool) => ({ type: 'function', function: tool })),
      // Reasoning models only; a model without reasoning rejects it and says so.
      ...(request.thinking !== 'default' ? { reasoning_effort: request.thinking } : {}),
    }),
  }),
  read: (json, history) => {
    const choice = obj(list(obj(json).choices)[0]);
    const message = obj(choice.message);
    const toolCalls = list(message.tool_calls).map(obj);
    const calls: AiToolCall[] = toolCalls.map((call) => {
      const fn = obj(call.function);
      return { id: str(call.id), name: str(fn.name), input: parseArguments(fn.arguments) };
    });
    const reason = str(choice.finish_reason);
    const refusal = str(message.refusal);
    return {
      history: [
        ...history,
        {
          role: 'assistant',
          content: message.content ?? null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
      ],
      text: refusal || str(message.content),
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
  },
  models: (key) => ({
    url: 'https://api.openai.com/v1/models',
    method: 'GET',
    headers: { authorization: `Bearer ${key}` },
  }),
  readModels: (json) =>
    list(obj(json).data)
      .map((model) => str(obj(model).id))
      .filter((id) => !OPENAI_NOT_CHAT.test(id)),
};

/* ── Gemini: POST /v1beta/models/{model}:generateContent ──────────────────── */

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
// Gemini may omit call ids; these stand in, and are never sent back as real ones.
const GEMINI_LOCAL_ID = 'local-call-';
const GEMINI_BLOCKED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);

const gemini: Adapter = {
  extend: (history, input) => [
    ...history,
    'text' in input
      ? { role: 'user', parts: [{ text: input.text }] }
      : {
          role: 'user',
          parts: input.results.map((result) => ({
            functionResponse: {
              name: result.name,
              ...(result.id.startsWith(GEMINI_LOCAL_ID) ? {} : { id: result.id }),
              response: result.isError ? { error: result.content } : { result: result.content },
            },
          })),
        },
  ],
  chat: (key, request, history) => ({
    url: `${GEMINI}/${encodeURIComponent(request.model)}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: history,
      tools: [{ functionDeclarations: request.tools }],
      ...(request.thinking !== 'default'
        ? { generationConfig: { thinkingConfig: { thinkingLevel: request.thinking } } }
        : {}),
    }),
  }),
  read: (json, history) => {
    const body = obj(json);
    const candidate = obj(list(body.candidates)[0]);
    const content = obj(candidate.content);
    const parts = list(content.parts).map(obj);
    const calls: AiToolCall[] = parts.flatMap((part, index) => {
      if (part.functionCall === undefined) return [];
      const call = obj(part.functionCall);
      return [
        {
          id: str(call.id) || `${GEMINI_LOCAL_ID}${String(index)}`,
          name: str(call.name),
          input: obj(call.args),
        },
      ];
    });
    const reason = str(candidate.finishReason);
    const blocked = str(obj(body.promptFeedback).blockReason) !== '' || GEMINI_BLOCKED.has(reason);
    return {
      // Replayed whole: parts carry thought signatures the next request must return.
      history: parts.length > 0 ? [...history, { role: 'model', parts }] : history,
      text: parts
        .filter((part) => part.thought !== true)
        .map((part) => str(part.text))
        .filter(Boolean)
        .join('\n\n'),
      calls,
      stop: calls.length > 0 ? 'tools' : blocked ? 'refusal' : reason === 'MAX_TOKENS' ? 'limit' : 'end',
    };
  },
  models: (key) => ({
    url: `${GEMINI}?pageSize=1000`,
    method: 'GET',
    headers: { 'x-goog-api-key': key },
  }),
  readModels: (json) =>
    list(obj(json).models)
      .map(obj)
      .filter((model) => list(model.supportedGenerationMethods).includes('generateContent'))
      .map((model) => str(model.name).replace(/^models\//, '')),
};

/* Gemini streaming: the same request to `streamGenerateContent`, answered as a series of
   partial responses. The pieces are shown as they arrive and then folded back into one
   ordinary response, so everything after this point is the non-streaming path. */

export function geminiStreamRequest(request: HttpRequest): HttpRequest {
  return { ...request, url: request.url.replace(':generateContent', ':streamGenerateContent?alt=sse') };
}

/** The visible text in one streamed piece: not thoughts, not tool calls. */
export function geminiChunkText(chunk: unknown): string {
  return list(obj(obj(list(obj(chunk).candidates)[0]).content).parts)
    .map(obj)
    .filter((part) => part.thought !== true)
    .map((part) => str(part.text))
    .join('');
}

/** Fold streamed pieces into the single response `generateContent` would have returned. */
export function mergeGeminiChunks(chunks: readonly unknown[]): unknown {
  const parts: Json[] = [];
  let finishReason = '';
  let promptFeedback: unknown;
  let usageMetadata: unknown;
  for (const chunk of chunks) {
    const chunkObj = obj(chunk);
    const candidate = obj(list(chunkObj.candidates)[0]);
    finishReason = str(candidate.finishReason) || finishReason;
    promptFeedback = chunkObj.promptFeedback ?? promptFeedback;
    usageMetadata = chunkObj.usageMetadata ?? usageMetadata;
    for (const part of list(obj(candidate.content).parts).map(obj)) {
      const last = parts.at(-1);
      // Plain text runs are joined; anything carrying a signature or a call stays its own part.
      const plain = (p: Json): boolean => Object.keys(p).every((key) => key === 'text' || key === 'thought');
      if (last && plain(last) && plain(part) && last.thought === part.thought) last.text = str(last.text) + str(part.text);
      else parts.push({ ...part });
    }
  }
  return {
    candidates: [{ content: { role: 'model', parts }, finishReason }],
    ...(promptFeedback !== undefined ? { promptFeedback } : {}),
    ...(usageMetadata !== undefined ? { usageMetadata } : {}),
  };
}

/* Google Search through Gemini is its own single-shot request: Gemini cannot mix search
   with the assistant's function tools in one call. */

export function searchRequest(key: string, model: string, query: string): HttpRequest {
  return {
    url: `${GEMINI}/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: query }] }],
      tools: [{ google_search: {} }],
      systemInstruction: {
        parts: [{ text: 'Answer from the search results, briefly and factually. Name papers, authors, dates and exact titles where they matter. Say so if the results do not answer the question.' }],
      },
    }),
  };
}

export function readSearch(json: unknown): AiSearch {
  const candidate = obj(list(obj(json).candidates)[0]);
  const answer = list(obj(candidate.content).parts)
    .map(obj)
    .filter((part) => part.thought !== true)
    .map((part) => str(part.text))
    .join('')
    .trim();
  const seen = new Set<string>();
  const sources = list(obj(candidate.groundingMetadata).groundingChunks)
    .map((chunk) => obj(obj(chunk).web))
    .map((web) => ({ title: str(web.title), url: str(web.uri) }))
    .filter(({ url }) => url !== '' && !seen.has(url) && Boolean(seen.add(url)));
  return { answer, sources };
}

/* Reading a PDF is its own single-shot request because the document is far too large
   to ride in the conversation. */

export function pdfRequest(key: string, model: string, pdfBase64: string): HttpRequest {
  return {
    url: `${GEMINI}/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'application/pdf', data: pdfBase64 } },
            {
              text: 'Read this document and report, as plain text under these headings: Title; Authors; Year and venue (if stated); What it is (one sentence); Summary (one paragraph); Key points (up to six short bullets); Key insight (one sentence). Report only what the document says; write "not stated" where it does not say.',
            },
          ],
        },
      ],
    }),
  };
}

/** Speech to text through Gemini, which takes audio as an ordinary content part. */
export function transcriptionRequest(key: string, model: string, wavBase64: string): HttpRequest {
  return {
    url: `${GEMINI}/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
            {
              text: 'Transcribe this recording exactly as spoken, in the language spoken, with normal punctuation. Reply with the transcript only. If there is no speech, reply with nothing.',
            },
          ],
        },
      ],
    }),
  };
}

export function speechRequest(key: string, model: string, text: string, voice: GeminiVoice): HttpRequest {
  return {
    url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
      response_format: { type: 'audio', mime_type: 'audio/wav' },
      generation_config: { speech_config: [{ voice }] },
    }),
  };
}

/** The Interactions API returns its audio among any other model-output content. */
export function readSpeech(json: unknown): string {
  const audio = list(obj(json).steps)
    .map(obj)
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => list(step.content).map(obj))
    .filter((part) => part.type === 'audio')
    .at(-1);
  const data = str(audio?.data);
  if (!data) throw new Error('Gemini returned no audio.');
  return data;
}

export const ADAPTERS: Record<Exclude<AiProvider, 'kimi'>, Adapter> = { anthropic, openai, gemini };

/** Every provider reports failures as `{ error: { message } }`, bar the odd string. */
export function errorMessage(status: number, json: unknown): string {
  const error = obj(json).error;
  const detail = typeof error === 'string' ? error : str(obj(error).message);
  if (status === 401 || status === 403) return `The key was rejected (${String(status)}). ${detail}`.trim();
  if (status === 429) return `Rate limited or out of quota. ${detail}`.trim();
  return `Request failed (${String(status)}). ${detail}`.trim();
}
