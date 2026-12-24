import pcmWorkletUrl from './pcm-worklet.ts?worker&url';
import { toBase64 } from './voice';

export const LIVE_INPUT_RATE = 16_000;
export const LIVE_OUTPUT_RATE = 24_000;

export function encodePcm(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  return bytes;
}

export interface LiveMicrophone {
  stop: () => void;
}

/** Capture PCM in small chunks so Gemini can hear and respond while the owner talks. */
export async function streamMicrophone(onAudio: (base64: string) => void, onLevel: (level: number) => void): Promise<LiveMicrophone> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: AudioWorkletNode | null = null;
  let mute: GainNode | null = null;
  let stopped = false;
  try {
    context = new AudioContext({ sampleRate: LIVE_INPUT_RATE });
    source = context.createMediaStreamSource(stream);
    await context.audioWorklet.addModule(pcmWorkletUrl);
    processor = new AudioWorkletNode(context, 'brain-pcm');
    mute = context.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    processor.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
      onLevel(event.data.level);
      onAudio(toBase64(new Uint8Array(event.data.pcm)));
    };
    const activeContext = context;
    const activeSource = source;
    const activeProcessor = processor;
    const activeMute = mute;
    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        activeProcessor.port.onmessage = null;
        activeProcessor.port.close();
        activeSource.disconnect();
        activeProcessor.disconnect();
        activeMute.disconnect();
        for (const track of stream.getTracks()) track.stop();
        void activeContext.close();
      },
    };
  } catch (error) {
    if (processor) {
      processor.port.onmessage = null;
      processor.port.close();
      processor.disconnect();
    }
    source?.disconnect();
    mute?.disconnect();
    for (const track of stream.getTracks()) track.stop();
    if (context) void context.close();
    throw error;
  }
}

export interface LivePlayback {
  push: (base64: string) => void;
  clear: () => void;
  close: () => void;
}

/** Schedule each incoming chunk immediately after the last, with no per-turn WAV wait. */
export function streamPlayback(onEmpty: () => void): LivePlayback {
  const context = new AudioContext({ sampleRate: LIVE_OUTPUT_RATE });
  void context.resume();
  const sources = new Set<AudioBufferSourceNode>();
  let nextStart = 0;
  let closed = false;

  const clear = (): void => {
    for (const source of sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    sources.clear();
    nextStart = 0;
  };

  return {
    push: (base64) => {
      if (closed) return;
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const samples = new Float32Array(Math.floor(bytes.length / 2));
      const view = new DataView(bytes.buffer);
      samples.forEach((_, index) => { samples[index] = view.getInt16(index * 2, true) / 0x8000; });
      if (samples.length === 0) return;
      const buffer = context.createBuffer(1, samples.length, LIVE_OUTPUT_RATE);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const start = Math.max(context.currentTime, nextStart);
      nextStart = start + buffer.duration;
      sources.add(source);
      source.onended = () => {
        sources.delete(source);
        source.disconnect();
        if (sources.size === 0) onEmpty();
      };
      source.start(start);
    },
    clear,
    close: () => {
      closed = true;
      clear();
      void context.close();
    },
  };
}
