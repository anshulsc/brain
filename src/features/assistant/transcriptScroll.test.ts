import { describe, expect, it } from 'vitest';

import {
  isAtTranscriptEnd,
  planTranscriptFollow,
  type TranscriptMetrics,
} from './transcriptScroll';

function followBrowserWrite(metrics: TranscriptMetrics, top: number | null): TranscriptMetrics {
  // The DOM clamps a requested scrollHeight to the greatest legal scrollTop.
  return top === null
    ? metrics
    : { ...metrics, scrollTop: Math.max(0, metrics.scrollHeight - metrics.clientHeight) };
}

describe('transcript following', () => {
  it('recognises the bottom with a small tolerance for fractional layout', () => {
    expect(isAtTranscriptEnd({ scrollTop: 9469, scrollHeight: 10_000, clientHeight: 500 })).toBe(
      true,
    );
    expect(isAtTranscriptEnd({ scrollTop: 9400, scrollHeight: 10_000, clientHeight: 500 })).toBe(
      false,
    );
  });

  it('keeps pace with a long streaming reply while pinned', () => {
    let position = { scrollTop: 19_500, scrollHeight: 20_000, clientHeight: 500 };
    let pinned = true;
    for (let chunk = 0; chunk < 250; chunk += 1) {
      position = { ...position, scrollHeight: position.scrollHeight + 40 };
      const plan = planTranscriptFollow(position, pinned, false);
      expect(plan.pinned).toBe(true);
      expect(plan.top).toBe(position.scrollHeight);
      pinned = plan.pinned;
      position = followBrowserWrite(position, plan.top);
      expect(isAtTranscriptEnd(position)).toBe(true);
    }
    expect(position.scrollHeight).toBe(30_000);
  });

  it('never writes a new position while the owner reads an earlier part of a long reply', () => {
    let position = { scrollTop: 3200, scrollHeight: 20_000, clientHeight: 500 };
    let pinned = false;
    for (let chunk = 0; chunk < 250; chunk += 1) {
      position = { ...position, scrollHeight: position.scrollHeight + 40 };
      const plan = planTranscriptFollow(position, pinned, false);
      expect(plan).toEqual({ pinned: false, top: null });
      pinned = plan.pinned;
      position = followBrowserWrite(position, plan.top);
      expect(position.scrollTop).toBe(3200);
    }
  });

  it('always follows the owner’s own message, then resumes streaming at the bottom', () => {
    const reading = { scrollTop: 3200, scrollHeight: 20_000, clientHeight: 500 };
    const sent = planTranscriptFollow(reading, false, true);
    expect(sent).toEqual({ pinned: true, top: 20_000 });
    const next = { ...followBrowserWrite(reading, sent.top), scrollHeight: 20_100 };
    expect(planTranscriptFollow(next, sent.pinned, false).top).toBe(20_100);
  });

  it('re-pins after a jump or manual return to the latest message', () => {
    const position = { scrollTop: 9500, scrollHeight: 10_000, clientHeight: 500 };
    const pinned = isAtTranscriptEnd(position);
    expect(pinned).toBe(true);
    expect(planTranscriptFollow({ ...position, scrollHeight: 10_200 }, pinned, false)).toEqual({
      pinned: true,
      top: 10_200,
    });
  });
});
