import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { HandsFreeCommand } from '@shared/ipc/handsfree';
import { handsFreeBridge } from '@/core/desktop/handsfreeBridge';
import { useUi } from '@/core/state/ui';
import { projectHandsFree } from '@/features/assistant/core/handsfree';
import { useAssistantStore } from '@/features/assistant/core/store';
import AssistantPanel from './AssistantPanel';
import { AssistantRuntimeContext, type VoiceOwner } from './runtime';
import { useAssistant } from './useAssistant';
import { useLiveConversation } from './useLiveConversation';

/* ── Out-of-band 7.8 Hz audio-level pub-sub (OPT-13) ─────────────────────── */
type AudioLevelListener = (level: number) => void;
let currentAudioLevel = 0;
const audioLevelListeners = new Set<AudioLevelListener>();

function emitAssistantAudioLevel(level: number): void {
  if (currentAudioLevel === level) return;
  currentAudioLevel = level;
  for (const listener of audioLevelListeners) listener(level);
}

/** Subscribes to live voice audio levels without re-rendering AssistantRuntimeContext consumers. */
export function subscribeAssistantAudioLevel(listener: AudioLevelListener): () => void {
  audioLevelListeners.add(listener);
  listener(currentAudioLevel);
  return () => {
    audioLevelListeners.delete(listener);
  };
}

export function getAssistantAudioLevel(): number {
  return currentAudioLevel;
}

interface HydratedProps {
  notes?: (active: boolean) => ReactNode;
  initialCommand: HandsFreeCommand | null;
  onInitialCommandConsumed: () => void;
}

/**
 * Full Assistant runtime: mounts the 5 Firestore listeners (`useAssistant`) and live voice
 * conversation ONLY after the user opens the Assistant workspace or activates the Voice Orb.
 */
function HydratedAssistantRuntime({
  notes,
  initialCommand,
  onInitialCommandConsumed,
}: HydratedProps) {
  const assistant = useAssistant();
  const [owner, setOwner] = useState<VoiceOwner | null>(null);
  const ownerRef = useRef<VoiceOwner | null>(null);
  const lastAudioLevel = useRef(0);
  const handleAudioLevel = useCallback((level: number): void => {
    if (lastAudioLevel.current === level) return;
    lastAudioLevel.current = level;
    emitAssistantAudioLevel(level);
    if (ownerRef.current !== 'orb') return;
    void handsFreeBridge()
      .level(Math.min(1, Math.max(0, level * 6)))
      .catch(() => undefined);
  }, []);
  const conversation = useLiveConversation(
    assistant,
    () => {
      ownerRef.current = null;
      setOwner(null);
    },
    handleAudioLevel,
  );
  const {
    state: voiceState,
    live: voiceLive,
    output: voiceOutput,
    error: voiceError,
    waiting: voiceWaiting,
    start,
    stop,
    decide,
    sendText,
  } = conversation;
  const items = useAssistantStore((state) => state.items);

  const startVoice = useCallback(
    async (next: VoiceOwner): Promise<boolean> => {
      ownerRef.current = next;
      setOwner(next);
      const started = await start();
      if (!started && ownerRef.current === next) {
        ownerRef.current = null;
        setOwner(null);
      }
      return started;
    },
    [start],
  );

  const stopVoice = useCallback(
    (from?: VoiceOwner): void => {
      if (from && ownerRef.current !== from) return;
      ownerRef.current = null;
      setOwner(null);
      stop();
    },
    [stop],
  );

  // Store latest handlers in a ref so `handsFreeBridge().onCommand` subscribes ONCE per mount.
  const handlersRef = useRef({ startVoice, stopVoice, decide });
  useEffect(() => {
    handlersRef.current = { startVoice, stopVoice, decide };
  }, [decide, startVoice, stopVoice]);

  const dispatchOrbCommand = useCallback((command: HandsFreeCommand): void => {
    if (command.kind === 'start') void handlersRef.current.startVoice('orb');
    else if (command.kind === 'stop' || command.kind === 'dismiss') handlersRef.current.stopVoice('orb');
    else if (command.kind === 'decide') void handlersRef.current.decide(command.callId, command.approve);
  }, []);

  useEffect(() => {
    const bridge = handsFreeBridge();
    const unsubscribe = bridge.onCommand(dispatchOrbCommand);
    void bridge.ready().catch(() => undefined);
    return unsubscribe;
  }, [dispatchOrbCommand]);

  useEffect(() => {
    if (!initialCommand) return;
    onInitialCommandConsumed();
    dispatchOrbCommand(initialCommand);
  }, [dispatchOrbCommand, initialCommand, onInitialCommandConsumed]);

  useEffect(() => {
    const state = projectHandsFree({
      active: owner === 'orb',
      voice: voiceState,
      level: 0,
      heard: voiceLive,
      output: voiceOutput,
      error: voiceError,
      awaiting: voiceWaiting,
      items,
    });
    void handsFreeBridge()
      .publish(state)
      .catch(() => undefined);
  }, [items, owner, voiceError, voiceLive, voiceOutput, voiceState, voiceWaiting]);

  useEffect(
    () => () => {
      lastAudioLevel.current = 0;
      emitAssistantAudioLevel(0);
    },
    [],
  );

  const stableConversation = useMemo(
    () => ({
      state: voiceState,
      live: voiceLive,
      output: voiceOutput,
      error: voiceError,
      waiting: voiceWaiting,
      start,
      stop,
      decide,
      sendText,
    }),
    [decide, sendText, start, stop, voiceError, voiceLive, voiceOutput, voiceState, voiceWaiting],
  );

  const value = useMemo(
    () => ({ assistant, conversation: stableConversation, owner, startVoice, stopVoice }),
    [assistant, owner, stableConversation, startVoice, stopVoice],
  );

  return (
    <AssistantRuntimeContext.Provider value={value}>
      <AssistantPanel {...(notes !== undefined ? { notes } : {})} />
    </AssistantRuntimeContext.Provider>
  );
}

/**
 * Lazy-hydrating root mounted inside Shell (OPT-13).
 * At boot with Assistant closed and voice idle, attaches only the lightweight
 * `handsFreeBridge().onCommand` trigger (0 Firestore listeners until needed).
 * Once used it stays mounted: closing the workspace hides it, and the draft, the notes
 * and a reply still being written carry on (DESIGN.md §9).
 */
export default function AssistantRuntime({ notes }: { notes?: (active: boolean) => ReactNode }) {
  const assistantOpen = useUi((state) => state.assistantOpen);
  const [hydrated, setHydrated] = useState(assistantOpen);
  const [initialCommand, setInitialCommand] = useState<HandsFreeCommand | null>(null);
  if (assistantOpen && !hydrated) setHydrated(true);

  useEffect(() => {
    if (hydrated) return;
    const bridge = handsFreeBridge();
    const unsubscribe = bridge.onCommand((command) => {
      if (command.kind === 'start' || command.kind === 'decide') {
        setInitialCommand(command);
        setHydrated(true);
      }
    });
    void bridge.ready().catch(() => undefined);
    return unsubscribe;
  }, [hydrated]);

  const consumeInitialCommand = useCallback(() => {
    setInitialCommand(null);
  }, []);

  return (
    <>
      <span hidden data-assistant-runtime="mounted" />
      {hydrated && (
        <HydratedAssistantRuntime
          {...(notes !== undefined ? { notes } : {})}
          initialCommand={initialCommand}
          onInitialCommandConsumed={consumeInitialCommand}
        />
      )}
    </>
  );
}
