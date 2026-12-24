import { describe, expect, it } from 'vitest';

import { shouldSend, toBeaconPayload } from '@/core/utils/errorBeacon';

describe('toBeaconPayload', () => {
  it('keeps a minimal payload well-formed from the barest input', () => {
    const p = toBeaconPayload({ msg: 'boom', url: 'https://x/app', ts: 123 });
    expect(p).toEqual({ msg: 'boom', url: 'https://x/app', ts: 123 });
  });

  it('truncates stacks (and msg/url/src) below the rules caps', () => {
    const p = toBeaconPayload({
      msg: 'x'.repeat(5000),
      url: 'https://example.com/'.repeat(100),
      src: 's'.repeat(5000),
      stack: 'e'.repeat(5000),
      ts: 1,
    });
    expect(p.msg.length).toBeLessThanOrEqual(1000);
    expect(p.url.length).toBeLessThanOrEqual(500);
    expect(p.src?.length).toBeLessThanOrEqual(500);
    expect(p.stack?.length).toBeLessThanOrEqual(1000);
    expect(p.stack?.endsWith('…')).toBe(true);
  });

  it('drops absent/invalid optional fields instead of inventing them', () => {
    expect('src' in toBeaconPayload({ msg: 'm' })).toBe(false);
    expect('line' in toBeaconPayload({ msg: 'm', line: NaN })).toBe(false);
    const p = toBeaconPayload({ msg: 'm', line: 4.6, col: 2 });
    expect(p.line).toBe(5);
    expect(p.col).toBe(2);
  });

  it('survives the cross-origin Script error. case', () => {
    const p = toBeaconPayload({ msg: 'Script error.' });
    expect(p.msg).toBe('Script error.');
    expect(p.ts).toBeGreaterThan(0);
  });
});

describe('shouldSend', () => {
  it('dedupes the same message within 10 s, re-sends after', () => {
    const sent = new Map<string, number>();
    expect(shouldSend(sent, 'a', 1_000)).toBe(true);
    expect(shouldSend(sent, 'a', 5_000)).toBe(false);
    expect(shouldSend(sent, 'a', 11_001)).toBe(true);
    // Different message is not deduped by the first one's window.
    expect(shouldSend(sent, 'b', 2_000)).toBe(true);
  });

  it('evicts expired keys so the map stays bounded', () => {
    const sent = new Map<string, number>();
    shouldSend(sent, 'old', 1_000);
    shouldSend(sent, 'new', 100_000);
    expect(sent.has('old')).toBe(false);
  });
});
