import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeGeminiChunks, type HttpRequest } from '../providers/providers.js';
import { sendStream } from './http.js';

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('electron', () => ({ net: { fetch: mocks.fetch } }));

const request: HttpRequest = {
  url: 'https://generativelanguage.googleapis.com/test',
  method: 'POST',
  headers: {},
};

function geminiChunk(text: string): unknown {
  return { candidates: [{ content: { parts: [{ text }] } }] };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SSE streaming', () => {
  it('skips malformed and DONE frames and folds Gemini chunks incrementally', async () => {
    const body = [
      `data: ${JSON.stringify(geminiChunk('Hel'))}`,
      'data: {not-json}',
      '',
      'data: [DONE]',
      `data: ${JSON.stringify(geminiChunk('lo'))}`,
      'data: [DONE]',
      '',
    ].join('\n');
    mocks.fetch.mockResolvedValue(new Response(body));
    const deltas: unknown[][] = [];
    const result = await sendStream(request, 10_000, (chunk) => {
      deltas.push(
        ((chunk as { candidates: Array<{ content: { parts: unknown[] } }> }).candidates[0]?.content.parts ?? []),
      );
    });
    expect(deltas).toHaveLength(2);
    expect(result.chunks).toHaveLength(1);
    expect(JSON.stringify(mergeGeminiChunks(result.chunks))).toContain('Hello');
  });

  it('cancels and releases the reader after a mid-stream abort', async () => {
    const controller = new AbortController();
    const cancel = vi.fn(() => Promise.resolve());
    const releaseLock = vi.fn();
    const encoded = new TextEncoder().encode(`data: ${JSON.stringify(geminiChunk('start'))}\n\n`);
    let reads = 0;
    const read = vi.fn((): Promise<ReadableStreamReadResult<Uint8Array>> => {
      reads += 1;
      if (reads === 1) return Promise.resolve({ done: false, value: encoded });
      return new Promise((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        }, { once: true });
      });
    });
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => ({ read, cancel, releaseLock }) },
    } as unknown as Response;
    mocks.fetch.mockResolvedValue(response);
    const pending = sendStream(request, 10_000, () => undefined, controller.signal);
    while (reads < 2) await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(pending).rejects.toThrow('aborted');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});
