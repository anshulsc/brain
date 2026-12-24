import { useCallback, useEffect, useRef, useState } from 'react';

import type { Ran } from '@/features/assistant/core/agent';
import {
  assistantBridge,
  bridgeError,
  type AiToolCall,
  type AiToolResult,
  type LiveEvent,
  type LiveHistoryItem,
} from '@/core/desktop/aiBridge';
import { streamMicrophone, streamPlayback, type LiveMicrophone, type LivePlayback } from '@/features/assistant/core/liveAudio';
import { useAssistantStore } from '@/features/assistant/core/store';
import type { MemorySourceConversation } from '@/features/assistant/core/memory';
import { describeChange, TOOLS, type Change, type Snapshot } from '@/features/assistant/core/tools';
import { isSleepCommand } from '@/features/assistant/core/handsfree';
import { calendarVoiceDecision, pendingVoiceCalendar, speakCalendarApproval, stopApprovalSpeech } from '@/features/assistant/core/approvalVoice';
import type { VoiceState } from './useVoice';

interface LiveTools {
  runCall: (call: AiToolCall, source?: MemorySourceConversation & { text: string }) => Promise<Ran>;
  applyChange: (change: Change) => Promise<{ text: string; nodeId?: string }>;
  getSystem: () => string;
  getSnapshot: () => Snapshot;
}

interface PendingBatch {
  results: AiToolResult[];
  waiting: Set<string>;
}

/** The live, interruptible counterpart to typed chat. Only Gemini handles these turns. */
export function useLiveConversation(
  tools: LiveTools,
  onSleep?: () => void,
  onAudioLevel?: (level: number) => void,
) {
  const latest = useRef(tools);
  const sleep = useRef(onSleep);
  const audioLevel = useRef(onAudioLevel);
  useEffect(() => {
    latest.current = tools;
    sleep.current = onSleep;
    audioLevel.current = onAudioLevel;
  });
  const generation = useRef(0);
  const microphone = useRef<LiveMicrophone | null>(null);
  const playback = useRef<LivePlayback | null>(null);
  const unsubscribe = useRef<(() => void) | null>(null);
  const pending = useRef<PendingBatch | null>(null);
  const voiceDecision = useRef<((text: string) => void) | null>(null);
  const hearing = useRef(false);
  const heard = useRef('');
  const [state, setState] = useState<VoiceState>('idle');
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const [live, setLive] = useState('');
  const [output, setOutput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);

  const stop = useCallback(() => {
    stopApprovalSpeech();
    generation.current += 1;
    unsubscribe.current?.();
    unsubscribe.current = null;
    microphone.current?.stop();
    microphone.current = null;
    playback.current?.close();
    playback.current = null;
    pending.current = null;
    hearing.current = false;
    heard.current = '';
    setWaiting(false);
    audioLevel.current?.(0);
    setLive('');
    setOutput('');
    setError(null);
    setState('idle');
    void assistantBridge().liveStop().catch(() => undefined);
    void assistantBridge().computerCancel().catch(() => undefined);
  }, []);

  const fail = useCallback((reason: unknown, expected: number) => {
    if (generation.current !== expected) return;
    stop();
    setError(bridgeError(reason));
  }, [stop]);

  const saveTurn = useCallback((input: string, output: string) => {
    const store = useAssistantStore.getState();
    const additions: LiveHistoryItem[] = [];
    if (input) additions.push({ role: 'user', text: input });
    if (output) additions.push({ role: 'model', text: output });
    for (const turn of additions) store.add({ kind: turn.role === 'user' ? 'user' : 'assistant', text: turn.text });
    if (store.provider === 'gemini' && additions.length > 0) {
      store.patch({
        history: [
          ...store.history,
          ...additions.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
        ],
      });
    }
  }, []);

  const receive = useCallback((event: LiveEvent, expected: number) => {
    if (generation.current !== expected) return;
    if (event.kind === 'audio') {
      setState('speaking');
      playback.current?.push(event.data);
      return;
    }
    if (event.kind === 'transcript') {
      if (event.role === 'model') {
        // The reply is shown as it is spoken, not once the turn has finished.
        setOutput(event.text);
      } else {
        // A new utterance begins: the previous reply has been answered.
        if (!hearing.current) setOutput('');
        hearing.current = true;
        heard.current = event.text;
        setLive(event.text);
        if (isSleepCommand(event.text)) {
          stop();
          sleep.current?.();
        }
      }
      return;
    }
    if (event.kind === 'turn') {
      if (event.interrupted) playback.current?.clear();
      voiceDecision.current?.(event.input);
      saveTurn(event.input, event.output);
      if (event.output) setOutput(event.output);
      hearing.current = false;
      heard.current = '';
      setLive('');
      setState((current) => current === 'speaking' ? current : 'listening');
      return;
    }
    if (event.kind === 'error') {
      fail(new Error(event.message), expected);
      return;
    }

    setState('acting');
    void (async () => {
      const settled: AiToolResult[] = [];
      const waitingFor: string[] = [];
      for (const call of event.calls) {
        const ran = await latest.current.runCall(call, {
          kind: 'conversation',
          conversationId: useAssistantStore.getState().id,
          text: heard.current,
        });
        if (generation.current !== expected) return;
        if (ran.kind === 'change') {
          waitingFor.push(call.id);
          useAssistantStore.getState().add({
            kind: 'change',
            call,
            change: ran.change,
            card: describeChange(ran.change, latest.current.getSnapshot()),
            state: 'pending',
          });
        } else {
          useAssistantStore.getState().add({
            kind: 'activity',
            note: ran.note,
            isError: ran.isError === true,
            ...(ran.nodeId !== undefined ? { nodeId: ran.nodeId } : {}),
          });
          settled.push({ id: call.id, name: call.name, content: ran.content, ...(ran.isError ? { isError: true } : {}) });
        }
      }
      if (waitingFor.length > 0) {
        pending.current = { results: settled, waiting: new Set(waitingFor) };
        setWaiting(true);
        const approval = pendingVoiceCalendar(useAssistantStore.getState().items);
        if (approval) {
          setState('listening');
          speakCalendarApproval(approval.card);
        }
      } else {
        await assistantBridge().liveSend({ kind: 'tools', results: settled });
        if (generation.current === expected) setState('thinking');
      }
    })().catch((reason: unknown) => { fail(reason, expected); });
  }, [fail, saveTurn, stop]);

  const decide = useCallback(async (callId: string, approve: boolean) => {
    const batch = pending.current;
    const store = useAssistantStore.getState();
    const item = store.items.find((entry) => entry.kind === 'change' && entry.call.id === callId && (entry.state === 'pending' || entry.state === 'uncertain'));
    if (!batch || item?.kind !== 'change') return;
    store.begin(callId);
    let result: AiToolResult;
    if (!approve) {
      result = { id: callId, name: item.call.name, content: 'The owner declined this change. Do not retry it.', isError: true };
      store.settle(callId, 'declined', result);
    } else {
      try {
        const outcome = await latest.current.applyChange(item.change);
        result = { id: callId, name: item.call.name, content: outcome.text };
        store.settle(callId, 'approved', result, outcome.nodeId !== undefined ? { nodeId: outcome.nodeId } : {});
      } catch (reason) {
        result = { id: callId, name: item.call.name, content: `Failed: ${bridgeError(reason)}`, isError: true };
        store.settle(callId, 'failed', result, { detail: bridgeError(reason) });
      }
    }
    batch.results.push(result);
    batch.waiting.delete(callId);
    if (batch.waiting.size > 0) {
      const next = pendingVoiceCalendar(useAssistantStore.getState().items);
      if (next) speakCalendarApproval(next.card);
      return;
    }
    pending.current = null;
    setWaiting(false);
    try {
      await assistantBridge().liveSend({ kind: 'tools', results: batch.results });
      if (generation.current > 0) setState('thinking');
    } catch (reason) {
      setError(bridgeError(reason));
      stop();
    }
  }, [stop]);

  useEffect(() => {
    voiceDecision.current = (text) => {
      const item = pendingVoiceCalendar(useAssistantStore.getState().items);
      if (!item) return;
      const decision = calendarVoiceDecision(text, true);
      if (decision === null) return;
      stopApprovalSpeech();
      void decide(item.call.id, decision);
    };
    return () => {
      voiceDecision.current = null;
    };
  }, [decide]);

  const start = useCallback(async (): Promise<boolean> => {
    if (generation.current > 0 && stateRef.current !== 'idle') return true;
    stop();
    const expected = generation.current;
    setError(null);
    setState('connecting');
    const bridge = assistantBridge();
    unsubscribe.current = bridge.onLive((event) => { receive(event, expected); });
    try {
      const store = useAssistantStore.getState();
      const history = store.items.flatMap((item): LiveHistoryItem[] =>
        item.kind === 'user' ? [{ role: 'user', text: item.text }] : item.kind === 'assistant' ? [{ role: 'model', text: item.text }] : [],
      ).slice(-100);
      await bridge.liveStart({ voice: store.voice, system: latest.current.getSystem(), tools: TOOLS, history });
      if (generation.current !== expected) return false;
      playback.current = streamPlayback(() => {
        if (generation.current === expected) setState((current) => current === 'speaking' ? 'listening' : current);
      });
      const mic = await streamMicrophone((data) => {
        if (pending.current && !pendingVoiceCalendar(useAssistantStore.getState().items)) return;
        void bridge.liveSend({ kind: 'audio', data }).catch((reason: unknown) => { fail(reason, expected); });
      }, (level) => { audioLevel.current?.(level); });
      if (generation.current !== expected) {
        mic.stop();
        return false;
      }
      microphone.current = mic;
      setState('listening');
      return true;
    } catch (reason) {
      setError(/denied|NotAllowed|Permission/i.test(bridgeError(reason))
        ? 'Brain has no microphone access. Allow it in System Settings, Privacy & Security, Microphone.'
        : bridgeError(reason));
      stop();
      return false;
    }
  }, [fail, receive, stop]);

  const sendText = useCallback(async (text: string) => {
    heard.current = text;
    const store = useAssistantStore.getState();
    store.add({ kind: 'user', text });
    if (store.provider === 'gemini') store.patch({ history: [...store.history, { role: 'user', parts: [{ text }] }] });
    try {
      await assistantBridge().liveSend({ kind: 'text', text });
    } catch (reason) {
      setError(bridgeError(reason));
      stop();
    }
  }, [stop]);

  // The runtime owns this hook; only its teardown releases the microphone and socket.
  useEffect(() => stop, [stop]);

  return { state, live, output, error, waiting, start, stop, decide, sendText };
}

