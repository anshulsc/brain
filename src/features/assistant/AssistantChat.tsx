import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';

import {
  buildPromptWithAttachments,
  readBrowserFileAsBase64,
  toAttachmentMeta,
} from '@/features/assistant/core/attachments';
import { cx } from '@/core/utils/cx';
import { assistantBridge, bridgeError, type AiAttachment, type AiProvider } from '@/core/desktop/aiBridge';
import { useMemory } from '@/features/assistant/core/memory';
import { allSkills, expandSkill, type Skill } from '@/features/assistant/core/skills';
import { useAssistantStore, type ChatAttachmentMeta } from '@/features/assistant/core/store';
import { AssistantSettings } from './AssistantSettings';
import { subscribeAssistantAudioLevel } from './AssistantRuntime';
import { ChatHome } from './ChatHome';
import { Composer } from './Composer';
import { History } from './History';
import { ModelPickerDialog } from './ModelPickerDialog';
import { OrchestrationPanel } from './OrchestrationPanel';
import { RunHistory } from './RunHistory';
import { Transcript } from './Transcript';
import { useAssistantRuntime } from './runtime';
import { useTranscriptScroll } from './useTranscriptScroll';
import { useVoice, type VoiceState } from './useVoice';

const NO_KEYS: Record<AiProvider, boolean> = { anthropic: false, openai: false, gemini: false, kimi: false };
export type AssistantView = 'chat' | 'settings' | 'history' | 'agents';

const MemoTranscript = memo(Transcript);

/**
 * Isolated composer shell owning `draft`, file attachments, dictation, and the 7.8 Hz
 * live audio level subscription so keystrokes & audio ticks never re-render `<Transcript>` (OPT-13).
 */
function AssistantChatComposer({
  active,
  talk,
  blocked,
  running,
  canStop,
  waiting,
  provider,
  model,
  thinking,
  voiceName,
  skills,
  conversationVoice,
  onStop,
  onModel,
  onSetTalking,
  onSubmitMessage,
  draftBridgeRef,
}: {
  active: boolean;
  talk: boolean;
  blocked: string | null;
  /** A run is working or waiting for an answer, so Stop takes the place of Send. */
  running: boolean;
  canStop: boolean;
  waiting: boolean;
  provider: AiProvider;
  model: string;
  thinking: string;
  voiceName: string;
  skills: readonly Skill[];
  conversationVoice: { state: VoiceState; live: string; error: string | null; waiting: boolean };
  onStop: () => void;
  onModel: () => void;
  onSetTalking: (on: boolean) => void;
  onSubmitMessage: (display: string, fullPrompt: string, attachmentsMeta: ChatAttachmentMeta[]) => void;
  draftBridgeRef: React.RefObject<((text: string) => void) | null>;
}) {
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<AiAttachment[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const liveLevel = talk ? audioLevel : 0;

  useEffect(() => {
    draftBridgeRef.current = setDraft;
    return () => {
      draftBridgeRef.current = null;
    };
  }, [draftBridgeRef]);

  // Subscribe to the 7.8 Hz audio-level bus ONLY while talk mode is actively listening.
  useEffect(() => {
    if (!talk) return;
    return subscribeAssistantAudioLevel(setAudioLevel);
  }, [talk]);

  const dictation = useVoice((text) => {
    if (text) setDraft((current) => (current ? `${current.trimEnd()} ${text}` : text));
  });
  const { start: startDictation, stop: stopDictation, cancel: cancelDictation } = dictation;

  useEffect(() => {
    if (!active) cancelDictation();
  }, [active, cancelDictation]);

  const pickFiles = async (): Promise<void> => {
    setAttaching(true);
    setAttachError(null);
    try {
      const picked = await assistantBridge().pickFiles();
      if (picked.length > 0) setAttachments((prev) => [...prev, ...picked].slice(0, 8));
    } catch (err) {
      setAttachError(bridgeError(err));
    } finally {
      setAttaching(false);
    }
  };

  const dropFiles = async (files: readonly File[]): Promise<void> => {
    setAttaching(true);
    setAttachError(null);
    try {
      const added: AiAttachment[] = [];
      for (const file of files.slice(0, 8)) {
        const base64 = await readBrowserFileAsBase64(file);
        added.push(await assistantBridge().readFile(file.name, base64));
      }
      if (added.length > 0) setAttachments((prev) => [...prev, ...added].slice(0, 8));
    } catch (err) {
      setAttachError(bridgeError(err));
    } finally {
      setAttaching(false);
    }
  };

  const handleSend = (explicitText?: string): void => {
    const message = (explicitText ?? draft).trim();
    const pendingFiles = attachments;
    if ((!message && pendingFiles.length === 0) || blocked !== null) return;
    setDraft('');
    setAttachments([]);
    setAttachError(null);
    const display = message || `Attached ${String(pendingFiles.length)} ${pendingFiles.length === 1 ? 'file' : 'files'}`;
    const basePrompt = message ? (expandSkill(skills, message) ?? message) : '';
    const fullPrompt = buildPromptWithAttachments(basePrompt, pendingFiles);
    onSubmitMessage(display, fullPrompt, pendingFiles.map(toAttachmentMeta));
  };

  return (
    <Composer
      draft={draft}
      onDraft={setDraft}
      onSend={handleSend}
      skills={skills}
      blocked={blocked}
      running={running}
      canStop={canStop}
      onStop={onStop}
      provider={provider}
      attachments={attachments}
      attaching={attaching}
      attachError={attachError}
      onPickFiles={() => { void pickFiles(); }}
      onDropFiles={(files) => { void dropFiles(files); }}
      onRemoveAttachment={(index) => {
        setAttachments((prev) => prev.filter((_, idx) => idx !== index));
      }}
      placeholder={
        waiting || conversationVoice.waiting
          ? 'Approve or skip the changes above first'
          : talk
            ? 'Talk mode is on. Just speak.'
            : 'Ask, paste a link, or drop .md / .pdf / any file'
      }
      model={
        talk
          ? `Gemini Live · ${voiceName}`
          : thinking === 'default'
            ? model
            : `${model} · ${thinking}`
      }
      onModel={onModel}
      voice={talk ? { ...conversationVoice, level: liveLevel } : dictation}
      talk={talk}
      onMic={() => {
        if (dictation.state === 'listening') void stopDictation();
        else void startDictation(false);
      }}
      onTalk={() => {
        cancelDictation();
        onSetTalking(!talk);
      }}
    />
  );
}

export function AssistantChat({
  active,
  view,
  onView,
}: {
  active: boolean;
  view: AssistantView;
  onView: (view: AssistantView) => void;
}) {
  const {
    id,
    items,
    busy,
    error,
    provider,
    waiting,
    thinking,
    conversations,
    run,
    voice: voiceName,
    model,
    remove,
  } = useAssistantStore(
    useShallow((state) => ({
      id: state.id,
      items: state.items,
      busy: state.busy,
      error: state.error,
      provider: state.provider,
      waiting: state.waiting !== null,
      thinking: state.thinking,
      conversations: state.conversations,
      run: state.run,
      voice: state.voice,
      model: state.models[state.provider],
      remove: state.remove,
    })),
  );
  const { assistant, conversation, owner, startVoice, stopVoice } = useAssistantRuntime();
  const { ready, send, decide, decideAll, cancel } = assistant;
  const talk = owner === 'chat';
  const [saved, setSaved] = useState<Record<AiProvider, boolean> | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const draftBridgeRef = useRef<((text: string) => void) | null>(null);

  const refresh = useCallback(() => {
    void assistantBridge().status().then(setSaved).catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);

  const tail = items.at(-1);
  const { scrollerRef, contentRef, showJump, scrollHandlers, jumpToLatest } = useTranscriptScroll({
    active: active && view === 'chat',
    conversation: id,
    itemCount: items.length,
    ownMessage: tail?.kind === 'user',
    busy,
  });

  const usable = saved?.[provider] === true && model !== '';
  const shown = saved !== null && !usable ? 'settings' : view;
  const hasApplying = useMemo(
    () => items.some((item) => item.kind === 'change' && item.state === 'applying'),
    [items],
  );
  const blocked = talk
    ? !saved?.gemini || !ready || conversation.state === 'connecting'
      ? 'Not ready'
      : conversation.waiting
        ? 'Approve or skip the changes first'
        : null
    : !usable || !ready
      ? 'Not ready'
      : busy
        ? 'Waiting for the reply'
        : waiting
          ? 'Approve or skip the changes first'
          : null;

  const setTalking = useCallback(
    (on: boolean) => {
      if (on) void startVoice('chat');
      else stopVoice('chat');
    },
    [startVoice, stopVoice],
  );

  const changeView = useCallback(
    (next: AssistantView): void => {
      if (next !== 'chat') setTalking(false);
      onView(next);
    },
    [onView, setTalking],
  );

  const notes = useMemory((state) => state.notes);
  const skills = useMemo(() => allSkills(notes), [notes]);

  const submitPrepared = useCallback(
    (display: string, fullPrompt: string, attachmentsMeta: ChatAttachmentMeta[]) => {
      if (talk) void conversation.sendText(fullPrompt);
      else send(display, fullPrompt, attachmentsMeta);
    },
    [conversation, send, talk],
  );

  const submitStarter = useCallback(
    (text: string) => {
      const message = text.trim();
      if (!message || blocked !== null) return;
      const fullPrompt = expandSkill(skills, message) ?? message;
      submitPrepared(message, fullPrompt, []);
    },
    [blocked, skills, submitPrepared],
  );

  const fillStarterDraft = useCallback((text: string) => {
    draftBridgeRef.current?.(text);
  }, []);

  const decideOne = useCallback(
    (call: string, approve: boolean): void => {
      void (conversation.waiting ? conversation.decide(call, approve) : decide(call, approve));
    },
    [conversation, decide],
  );

  const approveAll = useCallback(async (): Promise<void> => {
    if (!conversation.waiting) return decideAll(true);
    for (const item of useAssistantStore.getState().items) {
      if (item.kind === 'change' && item.state === 'pending')
        await conversation.decide(item.call.id, true);
    }
  }, [conversation, decideAll]);
  const approveEvery = useCallback(() => { void approveAll(); }, [approveAll]);

  const conversationVoice = useMemo(
    () => ({
      state: conversation.state,
      live: conversation.live,
      error: conversation.error,
      waiting: conversation.waiting,
    }),
    [conversation.error, conversation.live, conversation.state, conversation.waiting],
  );

  const openConversation = useCallback(
    (chat: string): void => {
      setTalking(false);
      assistant.open(chat);
      onView('chat');
    },
    [assistant, onView, setTalking],
  );

  return (
    <>
      {shown !== 'chat' && (
        <div key={shown} className="surface from-below min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {shown === 'settings' && <AssistantSettings saved={saved ?? NO_KEYS} onChange={refresh} />}
          {shown === 'agents' && <OrchestrationPanel />}
          {shown === 'history' && (
            <>
              <RunHistory
                conversations={conversations}
                current={id}
                currentRun={run}
                onOpen={openConversation}
                onResume={(chat) => { openConversation(chat); assistant.resume(chat); }}
                onCancel={cancel}
              />
              <History
                conversations={conversations}
                currentId={id}
                onOpen={openConversation}
                onRemove={(chat) => {
                  if (chat === id && busy) cancel();
                  remove(chat);
                }}
              />
            </>
          )}
        </div>
      )}

      {/* Stays mounted behind the other views, so the draft and reading position survive. */}
      <div hidden={shown !== 'chat'} className="assistant-view surface flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <div
            ref={scrollerRef}
            className="assistant-transcript h-full overflow-y-auto overscroll-contain px-4 py-4"
            {...scrollHandlers}
          >
            <div
              ref={contentRef}
              className="mx-auto flex min-h-full w-full max-w-(--prose-max) flex-col gap-4"
            >
              {items.length === 0 ? (
                <ChatHome onDraft={fillStarterDraft} onSubmit={submitStarter} onOpen={openConversation} />
              ) : (
                <MemoTranscript
                  key={id}
                  items={items}
                  busy={busy}
                  onDecide={decideOne}
                  onApproveAll={approveEvery}
                />
              )}
              {error && (
                <p role="alert" className="surface text-xs text-negative break-words">
                  {error}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={jumpToLatest}
            inert={!showJump}
            className={cx(
              'glass absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-md border border-hair bg-raised px-3 text-xs text-ink-hi shadow-overlay',
              'transition-[opacity,transform] duration-(--duration-std) ease-(--ease-out)',
              !showJump && 'translate-y-2 opacity-0',
            )}
          >
            <ArrowDown size={13} strokeWidth={1.5} aria-hidden /> Latest
          </button>
        </div>
        <footer className="shrink-0 px-3 pb-3">
          <AssistantChatComposer
            active={active}
            talk={talk}
            blocked={blocked}
            running={busy || waiting}
            canStop={!hasApplying}
            waiting={waiting}
            provider={provider}
            model={model}
            thinking={thinking}
            voiceName={voiceName}
            skills={skills}
            conversationVoice={conversationVoice}
            onStop={cancel}
            onModel={() => {
              if (talk) changeView('settings');
              else setModelPickerOpen(true);
            }}
            onSetTalking={setTalking}
            onSubmitMessage={submitPrepared}
            draftBridgeRef={draftBridgeRef}
          />
        </footer>
      </div>
      {modelPickerOpen && (
        <ModelPickerDialog
          open={modelPickerOpen}
          saved={saved ?? NO_KEYS}
          onClose={() => { setModelPickerOpen(false); }}
          onOpenSettings={() => { changeView('settings'); }}
        />
      )}
    </>
  );
}
