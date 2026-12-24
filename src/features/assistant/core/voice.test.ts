import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodeWav, encodeWavPcmChunks, plainSpeech, record, silenceDetector, toBase64 } from './voice';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('encodeWav', () => {
  it('writes a 16-bit mono PCM header and clamps the samples', () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2]), 16_000);
    const view = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
    expect([text(0), text(8), text(36)]).toEqual(['RIFF', 'WAVE', 'data']);
    expect(view.getUint32(4, true)).toBe(wav.length - 8);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(40, true)).toBe(8);
    expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([0, 32767, -32768, 32767]);
  });

  it('wraps accumulated PCM chunks without re-decoding audio', () => {
    const first = new Uint8Array([1, 0, 2, 0]);
    const second = new Uint8Array([3, 0, 4, 0]);
    const wav = encodeWavPcmChunks([first, second], 16_000);
    const view = new DataView(wav.buffer);
    expect(view.getUint32(40, true)).toBe(8);
    expect(Array.from(wav.subarray(44))).toEqual([1, 0, 2, 0, 3, 0, 4, 0]);
  });

  it('survives base64 at a size that would overflow one call', () => {
    const bytes = new Uint8Array(200_000).fill(65);
    expect(atob(toBase64(bytes))).toHaveLength(200_000);
  });
});

describe('incremental recording', () => {
  it('uses the streaming fallback and releases tracks and context on cancel', async () => {
    const stopTrack = vi.fn();
    const close = vi.fn(() => Promise.resolve());
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const processor = {
      fftSize: 0,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData: vi.fn(),
    };
    const mute = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
    class FallbackAudioContext {
      audioWorklet = { addModule: () => Promise.reject(new Error('no worklet')) };
      createMediaStreamSource() { return source; }
      createAnalyser() { return processor; }
      createGain() { return mute; }
      close() { return close(); }
    }
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: stopTrack }] }),
      },
    });
    vi.stubGlobal('AudioContext', FallbackAudioContext);
    vi.useFakeTimers();
    const active = await record(() => undefined);
    expect(source.connect).toHaveBeenCalledWith(processor);
    expect(vi.getTimerCount()).toBe(1);
    active.cancel();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('silenceDetector', () => {
  it('waits through speech and ends after the pause that follows it', () => {
    const heard = silenceDetector(0, { threshold: 0.1, hangMs: 1000, giveUpMs: 5000 });
    expect(heard(0, 500)).toBe('continue');
    expect(heard(0.5, 1000)).toBe('continue');
    expect(heard(0, 1900)).toBe('continue');
    expect(heard(0.5, 2000)).toBe('continue');
    expect(heard(0, 3100)).toBe('done');
  });

  it('gives up when nobody speaks', () => {
    const heard = silenceDetector(0, { threshold: 0.1, hangMs: 1000, giveUpMs: 5000 });
    expect(heard(0.01, 4000)).toBe('continue');
    expect(heard(0.01, 5001)).toBe('empty');
  });
});

describe('plainSpeech', () => {
  it('keeps the words and drops the markup', () => {
    expect(plainSpeech('## Done\n- **Created** `paper` [Attention](https://x.org/a)\nSee https://y.org now'))
      .toBe('Done Created paper Attention See a link now');
  });
});
