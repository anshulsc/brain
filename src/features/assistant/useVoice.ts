import { useCallback, useEffect, useRef, useState } from 'react';

import { assistantBridge, bridgeError } from '@/core/desktop/aiBridge';
import { MAX_RECORDING_MS, record, silenceDetector, stopSpeaking, type Recording } from '@/features/assistant/core/voice';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'acting' | 'speaking';

/** How often the words so far are transcribed and shown while still speaking. */
const LIVE_EVERY_MS = 2500;

/**
 * The microphone, as the composer sees it.
 *
 * While listening, what has been said so far is transcribed every couple of seconds
 * and offered as `live`, so the words appear as they are spoken. `handsFree` adds an
 * ear for the pause at the end of a sentence, which is what lets talk mode run without
 * a second click. `onFinal` receives the finished transcript ('' when nothing was said).
 */
export function useVoice(onFinal: (text: string) => void) {
  const [state, setState] = useState<VoiceState>('idle');
  const [level, setLevel] = useState(0);
  const [live, setLive] = useState('');
  const [error, setError] = useState<string | null>(null);
  const recording = useRef<Recording | null>(null);
  const generationRef = useRef(0);
  const timers = useRef<number[]>([]);
  const final = useRef(onFinal);
  useEffect(() => {
    final.current = onFinal;
  }, [onFinal]);

  const clear = (): void => {
    for (const timer of timers.current) window.clearInterval(timer);
    timers.current = [];
    setLevel(0);
  };

  const stop = useCallback(async () => {
    generationRef.current += 1;
    const expected = generationRef.current;
    const active = recording.current;
    if (!active) {
      clear();
      setState('idle');
      return;
    }
    recording.current = null;
    clear();
    setState('transcribing');
    try {
      const text = await assistantBridge().transcribe(await active.stop());
      if (generationRef.current !== expected) return;
      setState('idle');
      setLive('');
      final.current(text);
    } catch (err) {
      if (generationRef.current !== expected) return;
      setState('idle');
      setLive('');
      setError(bridgeError(err));
    }
  }, []);

  const cancel = useCallback(() => {
    generationRef.current += 1;
    recording.current?.cancel();
    recording.current = null;
    clear();
    stopSpeaking();
    setLive('');
    setState('idle');
  }, []);

  const start = useCallback(
    async (handsFree: boolean) => {
      if (recording.current) return;
      generationRef.current += 1;
      const expected = generationRef.current;
      setError(null);
      setLive('');
      stopSpeaking();
      const startedAt = performance.now();
      const heard = silenceDetector(startedAt);
      let shown = 0;
      try {
        const active = await record((loudness) => {
          const now = performance.now();
          if (now - shown > 80) {
            shown = now;
            setLevel(loudness);
          }
          if (!handsFree || recording.current !== active) return;
          const verdict = heard(loudness, now);
          if (verdict === 'done') void stop();
          else if (verdict === 'empty') {
            cancel();
            final.current('');
          }
        });
        if (generationRef.current !== expected) {
          active.cancel();
          return;
        }
        recording.current = active;
        setState('listening');

        let busy = false;
        timers.current.push(
          window.setInterval(() => {
            if (busy || recording.current !== active) return;
            busy = true;
            void active
              .snapshot()
              .then((audio) => assistantBridge().transcribe(audio))
              .then((text) => { if (recording.current === active) setLive(text); })
              // A missed preview costs nothing; the final pass is what counts.
              .catch(() => undefined)
              .finally(() => { busy = false; });
          }, LIVE_EVERY_MS),
          window.setInterval(() => {
            if (performance.now() - startedAt > MAX_RECORDING_MS) void stop();
          }, 1000),
        );
      } catch (err) {
        if (generationRef.current !== expected) return;
        setState('idle');
        const reason = bridgeError(err);
        setError(/denied|NotAllowed|Permission/i.test(reason) ? 'Brain has no microphone access. Allow it in System Settings, Privacy & Security, Microphone.' : reason);
      }
    },
    [cancel, stop],
  );

  // Closing the panel must not leave the microphone open or a voice talking.
  useEffect(() => cancel, [cancel]);

  return { state, level, live, error, start, stop, cancel };
}
