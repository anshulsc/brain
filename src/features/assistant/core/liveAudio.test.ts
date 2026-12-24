import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodePcm, LIVE_INPUT_RATE, LIVE_OUTPUT_RATE, streamMicrophone } from './liveAudio';

const trackStop = vi.fn();
const contextClose = vi.fn(() => Promise.resolve());

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('encodePcm', () => {
  it('writes little-endian 16-bit samples for Gemini Live', () => {
    const pcm = encodePcm(new Float32Array([0, 1, -1, 2]));
    const view = new DataView(pcm.buffer);
    expect([0, 2, 4, 6].map((at) => view.getInt16(at, true))).toEqual([0, 32767, -32768, 32767]);
  });

  it('uses the documented input and output rates', () => {
    expect(LIVE_INPUT_RATE).toBe(16_000);
    expect(LIVE_OUTPUT_RATE).toBe(24_000);
  });

  it('stops tracks and closes the context when worklet setup fails', async () => {
    const source = { disconnect: vi.fn() };
    class FailingAudioContext {
      audioWorklet = { addModule: () => Promise.reject(new Error('worklet unavailable')) };
      createMediaStreamSource() { return source; }
      close() { return contextClose(); }
    }
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: trackStop }] }),
      },
    });
    vi.stubGlobal('AudioContext', FailingAudioContext);
    await expect(streamMicrophone(() => undefined, () => undefined)).rejects.toThrow('worklet unavailable');
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(contextClose).toHaveBeenCalledTimes(1);
    expect(source.disconnect).toHaveBeenCalledTimes(1);
  });
});
