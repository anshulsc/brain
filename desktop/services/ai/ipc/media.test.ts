import { describe, expect, it, vi } from 'vitest';
import { readResponseBounded } from './media.js';

const MB = 1024 * 1024;

function endlessResponse(cancel: () => void, pulls: () => void): Response {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls();
      controller.enqueue(new Uint8Array(MB));
    },
    cancel,
  });
  return new Response(body, { headers: { 'content-type': 'text/html' } });
}

describe('bounded response streaming', () => {
  it('truncates and cancels an endless download at the limit', async () => {
    const cancel = vi.fn(() => undefined);
    const pulls = vi.fn();
    const response = endlessResponse(cancel, pulls);
    const result = await readResponseBounded(response, 2 * MB, 'truncate');
    expect(result.bytes).toHaveLength(2 * MB);
    expect(result.truncated).toBe(true);
    expect(pulls).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(response.body?.locked).toBe(false);
  });

  it('rejects a response that exceeds the PDF limit', async () => {
    const cancel = vi.fn(() => undefined);
    const response = endlessResponse(cancel, () => undefined);
    await expect(readResponseBounded(response, 15 * MB, 'reject')).rejects.toThrow(/byte limit/);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects an oversized declared length before reading the body', async () => {
    const response = new Response('not read', { headers: { 'content-length': String(16 * MB) } });
    await expect(readResponseBounded(response, 15 * MB, 'reject')).rejects.toThrow(/byte limit/);
    expect(response.body?.locked).toBe(false);
  });
});
