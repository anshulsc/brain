import { useState } from 'react';
import { ArrowUp, AudioLines, ChevronDown, Loader2, Mic, Paperclip, Square } from 'lucide-react';

import { ProviderIcon } from '@/components/icons/AgentIcons';
import type { AiAttachment, AiProvider } from '@/core/desktop/aiBridge';
import { matchSkills, parseSlash, type Skill } from '@/features/assistant/core/skills';
import { cx } from '@/core/utils/cx';
import { AttachmentChips } from './AttachmentChips';
import type { VoiceState } from './useVoice';

const VOICE_LABEL: Record<Exclude<VoiceState, 'idle'>, string> = {
  connecting: 'Starting Gemini',
  listening: 'Listening',
  transcribing: 'Writing it down',
  thinking: 'Thinking',
  acting: 'Using Brain',
  speaking: 'Speaking',
};

function RoundButton({
  label,
  active,
  ...rest
}: { label: string; active?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'press grid size-7.5 shrink-0 place-items-center rounded-full disabled:cursor-not-allowed',
        active
          ? 'chat-pulse bg-accent-soft text-accent'
          : 'text-ink-lo hover:bg-raised hover:text-ink-hi disabled:opacity-40',
      )}
      {...rest}
    />
  );
}

/**
 * Orca-inspired Native Chat composer: drag/paste/pick file uploads (.md, .pdf, any file),
 * brand-icon model picker dialog trigger, dictation, talk mode, and Send/Stop control.
 */
export function Composer({
  draft,
  onDraft,
  onSend,
  blocked,
  running,
  canStop,
  onStop,
  placeholder,
  provider,
  model,
  onModel,
  attachments = [],
  attaching = false,
  attachError = null,
  onPickFiles,
  onDropFiles,
  onRemoveAttachment,
  voice,
  talk,
  onMic,
  onTalk,
  skills,
}: {
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text?: string) => void;
  blocked: string | null;
  /** A run is working or waiting for an answer: nothing can be sent, so Send becomes Stop. */
  running: boolean;
  canStop: boolean;
  onStop: () => void;
  placeholder: string;
  provider: AiProvider;
  model: string;
  onModel: () => void;
  attachments?: readonly AiAttachment[];
  attaching?: boolean;
  attachError?: string | null;
  onPickFiles?: () => void;
  onDropFiles?: (files: readonly File[]) => void;
  onRemoveAttachment?: (index: number) => void;
  voice: { state: VoiceState; level: number; live: string; error: string | null };
  talk: boolean;
  onMic: () => void;
  onTalk: () => void;
  skills: readonly Skill[];
}) {
  const listening = voice.state === 'listening';
  const engaged = voice.state !== 'idle';
  const [dragging, setDragging] = useState(false);

  const slash = parseSlash(draft);
  const offered = slash?.naming ? matchSkills(skills, slash.name) : [];
  const [picked, setPicked] = useState(0);
  const index = Math.min(picked, Math.max(0, offered.length - 1));
  const choose = (skill: Skill): void => {
    setPicked(0);
    if (skill.takes && !skill.custom) onDraft(`/${skill.name} `);
    else onSend(`/${skill.name}`);
  };

  const canSend = blocked === null && !attaching && (draft.trim().length > 0 || attachments.length > 0);

  return (
    <div className="flex flex-col gap-1.5">
      {(engaged || voice.error || attachError) && (
        <div className="flex min-h-5 flex-wrap items-center gap-2 text-2xs" aria-live="polite">
          {voice.error && <p role="alert" className="text-negative">{voice.error}</p>}
          {attachError && <p role="alert" className="text-negative">{attachError}</p>}
          {!voice.error && engaged && (
            <>
              <span className="text-accent">{VOICE_LABEL[voice.state as Exclude<VoiceState, 'idle'>]}</span>
              {listening && (
                <span className="h-1 w-20 overflow-hidden rounded-xs bg-inset" aria-hidden>
                  <span
                    className="block h-full bg-accent transition-[width] duration-(--duration-micro)"
                    style={{ width: `${String(Math.min(100, voice.level * 600))}%` }}
                  />
                </span>
              )}
            </>
          )}
        </div>
      )}

      {offered.length > 0 && (
        <ul role="listbox" aria-label="Skills" className="glass surface from-below flex flex-col border border-hair bg-raised p-1 shadow-overlay">
          {offered.map((skill, at) => (
            <li key={skill.name} role="option" aria-selected={at === index}>
              <button
                type="button"
                onMouseEnter={() => { setPicked(at); }}
                onClick={() => { choose(skill); }}
                className={cx(
                  'flex w-full items-baseline gap-2.5 rounded-sm px-2.5 py-1.5 text-left transition-colors duration-(--duration-micro)',
                  at === index ? 'bg-base text-ink-hi' : 'text-ink',
                )}
              >
                <span className="font-mono text-2xs text-accent">/{skill.name}</span>
                <span className="min-w-0 grow truncate text-xs">{skill.title}</span>
                {skill.takes && (
                  <span className="shrink-0 text-2xs text-ink-faint">
                    {skill.custom ? 'yours' : `+ ${skill.takes}`}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => { setDragging(false); }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (onDropFiles && e.dataTransfer.files.length > 0) {
            onDropFiles(Array.from(e.dataTransfer.files));
          }
        }}
        className={cx(
          'glass-well chat-box rounded-md border bg-inset transition-[border-color,box-shadow] duration-(--duration-std)',
          dragging ? 'border-accent ring-2 ring-accent/25' : 'border-soft',
        )}
      >
        <AttachmentChips items={attachments} {...(onRemoveAttachment ? { onRemove: onRemoveAttachment } : {})} />
        {listening && voice.live && (
          <p className="px-3.5 pt-2.5 text-sm italic break-words text-ink-lo">{voice.live}</p>
        )}
        <textarea
          value={draft}
          rows={1}
          data-autofocus
          aria-label="Message the assistant"
          placeholder={
            dragging
              ? 'Drop .md, .pdf, or any file to attach…'
              : listening && voice.live
                ? ''
                : placeholder
          }
          onChange={(e) => { onDraft(e.target.value); }}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files);
            if (pasted.length > 0 && onDropFiles) {
              e.preventDefault();
              onDropFiles(pasted);
            }
          }}
          onKeyDown={(e) => {
            const skill = offered[index];
            if (skill && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault();
              setPicked((index + (e.key === 'ArrowDown' ? 1 : offered.length - 1)) % offered.length);
            } else if (skill && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
              e.preventDefault();
              choose(skill);
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (canSend) onSend();
            }
          }}
          className="block max-h-50 w-full field-sizing-content resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm text-ink-hi placeholder:text-ink-faint outline-none focus-visible:outline-none"
        />
        <div className="flex items-center gap-0.5 px-2 pb-2 pt-1">
          {onPickFiles && (
            <RoundButton
              label="Attach .md, .pdf, or any file"
              disabled={attaching || talk}
              onClick={onPickFiles}
            >
              {attaching ? <Loader2 size={14} className="animate-spin text-accent" /> : <Paperclip size={14} strokeWidth={1.5} />}
            </RoundButton>
          )}
          <RoundButton
            label={listening && !talk ? 'Stop dictating' : 'Dictate into the box'}
            active={listening && !talk}
            disabled={talk || voice.state === 'transcribing'}
            onClick={onMic}
          >
            {listening && !talk ? <Square size={12} strokeWidth={2} /> : <Mic size={14} strokeWidth={1.5} />}
          </RoundButton>
          <RoundButton
            label={talk ? 'Leave talk mode' : 'Talk mode: speak and listen, hands-free'}
            active={talk}
            onClick={onTalk}
          >
            <AudioLines size={14} strokeWidth={1.5} />
          </RoundButton>
          <button
            type="button"
            onClick={onModel}
            title="Switch provider, model, or thinking depth"
            className="press ml-0.5 inline-flex h-7 max-w-44 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-2xs text-ink-lo hover:bg-raised hover:text-ink-hi"
          >
            <ProviderIcon provider={provider} size={12} />
            <span className="truncate">{model || 'Pick model'}</span>
            <ChevronDown size={11} className="shrink-0 opacity-70" aria-hidden />
          </button>
          <span className="grow" />
          {/* One button, so Send turns into Stop in place and keeps its focus. */}
          <button
            type="button"
            aria-label={running ? 'Stop' : (blocked ?? 'Send')}
            title={running ? 'Stop' : (blocked ?? 'Send')}
            disabled={running ? !canStop : !canSend}
            onClick={() => {
              if (running) onStop();
              else onSend();
            }}
            className={cx(
              'press grid size-7.5 shrink-0 place-items-center rounded-full disabled:cursor-not-allowed',
              running
                ? 'border border-soft bg-raised text-ink-hi hover:border-ink-faint disabled:opacity-40'
                : 'bg-accent text-void hover:bg-accent/90 disabled:bg-raised disabled:text-ink-faint',
            )}
          >
            {running ? (
              <Square key="stop" size={10} fill="currentColor" className="surface from-center" aria-hidden />
            ) : (
              <ArrowUp key="send" size={15} strokeWidth={2} className="surface from-below" aria-hidden />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
