import { assistantBridge, type GeminiVoice } from '@/core/desktop/aiBridge';
import pcmWorkletUrl from './pcm-worklet.ts?worker&url';

/**
 * Voice for the assistant: record the microphone, hand back speech-ready audio, and
 * read replies aloud. Transcription and Gemini speech synthesis happen in the main
 * process, with the owner's key (desktop/ai/ipc.ts).
 */

/** 16 kHz mono is what speech models are trained on, and a minute of it is under 2 MB. */
export const SPEECH_RATE = 16_000;
/** A dictation longer than this is cut off rather than grown without bound. */
export const MAX_RECORDING_MS = 120_000;

function allocateWav(pcmBytes: number, sampleRate: number): { bytes: Uint8Array; view: DataView } {
  const bytes = new Uint8Array(44 + pcmBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, pcmBytes, true);
  return { bytes, view };
}

/** 16-bit PCM WAV: the one audio container every transcription service accepts. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const { bytes, view } = allocateWav(samples.length * 2, sampleRate);
  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  return bytes;
}

export function encodeWavPcmChunks(chunks: readonly Uint8Array[], sampleRate: number): Uint8Array {
  const pcmBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const { bytes } = allocateWav(pcmBytes, sampleRate);
  let offset = 44;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // In slices: spreading megabytes into one call overflows the argument stack.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Decides when someone has finished talking, for hands-free mode. `done` once speech
 * has been heard and then `hangMs` of quiet follows; `empty` if nobody speaks at all.
 */
export function silenceDetector(startedAt: number, { threshold = 0.015, hangMs = 1500, giveUpMs = 9000 } = {}) {
  let lastLoud: number | null = null;
  return (level: number, now: number): 'continue' | 'done' | 'empty' => {
    if (level > threshold) lastLoud = now;
    if (lastLoud === null) return now - startedAt > giveUpMs ? 'empty' : 'continue';
    return now - lastLoud > hangMs ? 'done' : 'continue';
  };
}

/** Markdown read aloud is noise; this keeps the words and drops the marks. */
export function plainSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^[#>\-*\s]+/gm, '')
    .replace(/[*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface Recording {
  /** What has been said so far, without stopping: base64 WAV for a live transcript. */
  snapshot: () => Promise<string>;
  /** Stops and resolves with base64 WAV at SPEECH_RATE. */
  stop: () => Promise<string>;
  cancel: () => void;
}

/** Start recording. PCM chunks accrue incrementally; snapshots only add a WAV container. */
export async function record(onLevel: (level: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let worklet: AudioWorkletNode | null = null;
  let fallback: AnalyserNode | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  let processor: AudioWorkletNode | AnalyserNode | null = null;
  let mute: GainNode | null = null;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let maxBytes = SPEECH_RATE * 2 * MAX_RECORDING_MS / 1000;
  let rolling = false;
  let released = false;

  const pushPcm = (bytes: Uint8Array): void => {
    if (released || bytes.byteLength === 0) return;
    if (rolling) {
      while (totalBytes + bytes.byteLength > maxBytes && chunks.length > 0) {
        const excess = totalBytes + bytes.byteLength - maxBytes;
        const first = chunks[0];
        if (!first) break;
        if (first.byteLength <= excess) {
          chunks.shift();
          totalBytes -= first.byteLength;
        } else {
          chunks[0] = first.subarray(excess);
          totalBytes -= excess;
        }
      }
      chunks.push(bytes);
      totalBytes += bytes.byteLength;
      return;
    }
    const remaining = Math.max(0, maxBytes - totalBytes);
    if (remaining === 0) return;
    const retained = bytes.subarray(0, remaining);
    chunks.push(retained);
    totalBytes += retained.byteLength;
  };
  const pushSamples = (samples: Float32Array): void => {
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    let energy = 0;
    samples.forEach((sample, index) => {
      const clamped = Math.max(-1, Math.min(1, sample));
      energy += clamped * clamped;
      view.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    });
    pushPcm(bytes);
    if (samples.length > 0) onLevel(Math.sqrt(energy / samples.length));
  };
  const release = (): void => {
    if (released) return;
    released = true;
    if (worklet) {
      worklet.port.onmessage = null;
      worklet.port.close();
    }
    if (fallbackTimer) clearInterval(fallbackTimer);
    fallbackTimer = null;
    source?.disconnect();
    processor?.disconnect();
    mute?.disconnect();
    for (const track of stream.getTracks()) track.stop();
    if (context) void context.close();
  };

  try {
    context = new AudioContext({ sampleRate: SPEECH_RATE });
    source = context.createMediaStreamSource(stream);
    try {
      await context.audioWorklet.addModule(pcmWorkletUrl);
      worklet = new AudioWorkletNode(context, 'brain-pcm');
      processor = worklet;
      worklet.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
        pushPcm(new Uint8Array(event.data.pcm));
        onLevel(event.data.level);
      };
    } catch {
      worklet?.disconnect();
      worklet = null;
      rolling = true;
      maxBytes = SPEECH_RATE * 2 * 15;
      fallback = context.createAnalyser();
      fallback.fftSize = 1024;
      const samples = new Float32Array(fallback.fftSize);
      fallbackTimer = setInterval(() => {
        fallback?.getFloatTimeDomainData(samples);
        pushSamples(samples);
      }, 64);
      processor = fallback;
    }
    source.connect(processor);
    mute = context.createGain();
    mute.gain.value = 0;
    processor.connect(mute);
    mute.connect(context.destination);
    return {
      snapshot: () => Promise.resolve(toBase64(encodeWavPcmChunks(chunks, SPEECH_RATE))),
      cancel: release,
      stop: () => {
        const audio = toBase64(encodeWavPcmChunks(chunks, SPEECH_RATE));
        release();
        return Promise.resolve(audio);
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

let playback: { stop: () => void } | null = null;
let speechGeneration = 0;

export function stopSpeaking(): void {
  speechGeneration += 1;
  playback?.stop();
}

/** Read text aloud in Gemini's voice. Resolves when it finishes or is stopped. */
export async function speak(text: string, voice: GeminiVoice): Promise<void> {
  const words = plainSpeech(text);
  if (!words) return;
  stopSpeaking();
  const generation = speechGeneration;
  const wav = await assistantBridge().synthesize(words, voice);
  if (generation !== speechGeneration) return;

  const binary = atob(wav);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  const audio = new Audio(url);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (playback?.stop === stop) playback = null;
      audio.pause();
      URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve();
    };
    const stop = (): void => { finish(); };
    playback = { stop };
    audio.addEventListener('ended', () => { finish(); }, { once: true });
    audio.addEventListener('error', () => { finish(new Error('Gemini’s reply could not be played.')); }, { once: true });
    void audio.play().catch((error: unknown) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });
  });
}
