import { net } from 'electron';
import { ADAPTERS, errorMessage, type HttpRequest } from '../providers/providers.js';
import {
  extractRateLimitHeaders,
  parseQuotaCooldownMs,
  type RateLimitReading,
} from '../accounts/accounts.js';
import { mergeGeminiChunks } from '../providers/providers.js';
import { latestFlashLite, type AiAccountProvider } from '../../../../shared/ipc/ai.js';
import { hasKeyFor, keyFor } from './context.js';

/** The provider is overloaded or silent: worth trying another model, unlike a bad request. */
export class Unavailable extends Error {}

/** Quota or rate-limit hit (HTTP 429): eligible for multi-account auto-failover. */
export class RateLimited extends Error {
  readonly cooldownMs: number;
  readonly rateLimits: RateLimitReading | null;

  constructor(message: string, cooldownMs: number, rateLimits: RateLimitReading | null) {
    super(message);
    this.cooldownMs = cooldownMs;
    this.rateLimits = rateLimits;
  }
}

const SLOW =
  'No answer in time; the provider may be overloaded. Try again, or pick another model in the assistant settings.';
const MAX_STREAM_PENDING_CHARS = 2 * 1024 * 1024;

export async function sendWithMeta(
  request: HttpRequest,
  timeoutMs = 120_000,
  signal?: AbortSignal,
  provider?: AiAccountProvider,
): Promise<{ json: unknown; rateLimits: RateLimitReading | null }> {
  let response: Response;
  try {
    response = await net.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
  } catch (error) {
    if (error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`)) {
      throw new Unavailable(SLOW);
    }
    throw error;
  }
  const rateLimits = provider ? extractRateLimitHeaders(provider, response.headers) : null;
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = { error: text.slice(0, 300) };
  }
  if (response.status === 429) {
    const msg = errorMessage(response.status, json);
    throw new RateLimited(msg, parseQuotaCooldownMs(msg, response.headers), rateLimits);
  }
  if (response.status === 503 || response.status === 529) {
    throw new Unavailable(errorMessage(response.status, json));
  }
  if (!response.ok) throw new Error(errorMessage(response.status, json));
  return { json, rateLimits };
}

export async function send(
  request: HttpRequest,
  timeoutMs = 120_000,
  signal?: AbortSignal,
): Promise<unknown> {
  return (await sendWithMeta(request, timeoutMs, signal)).json;
}

/**
 * A streamed request: `onChunk` sees each piece as it arrives. `firstByteMs` bounds the
 * wait for the model to start; once streaming begins, only the overall limit applies.
 */
export async function sendStream(
  request: HttpRequest,
  firstByteMs: number,
  onChunk: (chunk: unknown) => void,
  signal?: AbortSignal,
  provider?: AiAccountProvider,
): Promise<{ chunks: unknown[]; rateLimits: RateLimitReading | null }> {
  const control = new AbortController();
  const cancel = (): void => {
    control.abort();
  };
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  const start = { timedOut: false };
  const startTimer = setTimeout(() => {
    start.timedOut = true;
    control.abort();
  }, firstByteMs);
  const overallTimer = setTimeout(() => {
    control.abort();
  }, 180_000);
  const chunks: Record<string, unknown>[] = [];
  let chunkCount = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let done = false;
  try {
    const response = await net.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      signal: control.signal,
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
    const rateLimits = provider ? extractRateLimitHeaders(provider, response.headers) : null;
    if (!response.ok || !response.body) {
      const text = await response.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = { error: text.slice(0, 300) };
      }
      const failure = errorMessage(response.status, json);
      if (response.status === 429) {
        throw new RateLimited(failure, parseQuotaCooldownMs(failure, response.headers), rateLimits);
      }
      throw response.status === 503 || response.status === 529
        ? new Unavailable(failure)
        : new Error(failure);
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    const acceptLine = (line: string): void => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let chunk: unknown;
      try {
        chunk = JSON.parse(data);
      } catch {
        return;
      }
      chunks[0] = (
        chunks.length === 0 ? mergeGeminiChunks([chunk]) : mergeGeminiChunks([chunks[0], chunk])
      ) as Record<string, unknown>;
      chunkCount += 1;
      onChunk(chunk);
    };
    for (;;) {
      const next = await reader.read();
      done = next.done;
      if (done) break;
      clearTimeout(startTimer);
      const decoded = decoder.decode(next.value, { stream: true });
      if (pending.length + decoded.length > MAX_STREAM_PENDING_CHARS) {
        throw new Error('The provider stream exceeded the 2 MB frame limit.');
      }
      pending += decoded;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) acceptLine(line);
    }
    pending += decoder.decode();
    if (pending) acceptLine(pending);
    return { chunks, rateLimits };
  } catch (error) {
    if (start.timedOut && chunkCount === 0) throw new Unavailable(SLOW);
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(startTimer);
    clearTimeout(overallTimer);
    if (!done) void reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
  }
}

export async function geminiLite(): Promise<{ key: string; model: string }> {
  if (!hasKeyFor('gemini')) throw new Error('This needs a Gemini key.');
  const key = await keyFor('gemini');
  const model = latestFlashLite(
    ADAPTERS.gemini.readModels(await send(ADAPTERS.gemini.models(key), 15_000)),
  );
  if (!model) throw new Error('Google lists no Flash-Lite model to use.');
  return { key, model };
}
