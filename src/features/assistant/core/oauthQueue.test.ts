import { describe, expect, it } from 'vitest';

import { serializeOAuthRequest } from './oauthQueue';

describe('OAuth request serialization', () => {
  it('runs concurrent requests one at a time and continues after a failure', async () => {
    const events: string[] = [];
    let releaseFirst: () => void = () => {
      throw new Error('The first request did not start.');
    };
    const first = serializeOAuthRequest(async () => {
      events.push('first:start');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      events.push('first:end');
      throw new Error('cancelled');
    });
    const second = serializeOAuthRequest(() => {
      events.push('second');
      return Promise.resolve(2);
    });

    await Promise.resolve();
    expect(events).toEqual(['first:start']);
    releaseFirst();
    await expect(first).rejects.toThrow('cancelled');
    await expect(second).resolves.toBe(2);
    expect(events).toEqual(['first:start', 'first:end', 'second']);
  });
});
