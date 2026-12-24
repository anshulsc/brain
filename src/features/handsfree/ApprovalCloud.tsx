import { useEffect, useRef } from 'react';
import { ChevronUp, LayoutGrid, MessageSquare, Mic, Square, X } from 'lucide-react';

import type { HandsFreeCommand, HandsFreeState } from '@shared/ipc/handsfree';
import { Button, IconButton } from '@/components/ui/Button';
import { cx } from '@/core/utils/cx';
import { ApprovalCard } from './ApprovalCard';
import { WaveformMini } from './WaveformMini';

interface ApprovalCloudProps {
  state: HandsFreeState;
  closing: boolean;
  onCommand: (command: HandsFreeCommand) => void;
  onCollapse: () => void;
}

const DOT: Partial<Record<HandsFreeState['status'], string>> = {
  approval: 'bg-warning',
  error: 'bg-negative',
  idle: 'bg-ink-faint',
};

export function ApprovalCloud({ state, closing, onCommand, onCollapse }: ApprovalCloudProps) {
  const approval = state.approvals[0];
  const scroller = useRef<HTMLDivElement | null>(null);

  // Enter approves the decision on show, Escape folds the cloud away.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCollapse();
      } else if (event.key === 'Enter' && approval && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        onCommand({ kind: 'decide', callId: approval.callId, approve: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [approval, onCollapse, onCommand]);

  // The words stream in; keep the newest line in view.
  useEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [state.heard, state.reply]);

  const talking = state.heard !== '' || state.reply !== '';

  return (
    <section
      className={cx('orb-cloud flex flex-col', closing && 'orb-cloud-out')}
      aria-label="Hands-free details"
    >
      <header className="flex items-center gap-2.5 py-3 pr-2.5 pl-4">
        <span className={cx('size-2 shrink-0 rounded-full', DOT[state.status] ?? 'bg-accent')} aria-hidden />
        <h2 className="min-w-0 grow truncate font-display text-sm text-ink-hi" aria-live="polite">
          {state.caption}
        </h2>
        <WaveformMini status={state.status} />
        <IconButton label="Fold away" size="sm" onClick={onCollapse}>
          <ChevronUp size={15} strokeWidth={1.75} />
        </IconButton>
      </header>

      {approval ? (
        <ApprovalCard
          key={approval.callId}
          approval={approval}
          waiting={state.approvals.length - 1}
          hint={
            approval.preview === null
              ? approval.voice === true
                ? 'Say “Approve this event” or “Decline this event”. Only the shown calendar change can be approved.'
                : 'Nothing is written until you approve it.'
              : 'This approves this one action only.'
          }
          onDecide={(approve) => {
            onCommand({ kind: 'decide', callId: approval.callId, approve });
          }}
        />
      ) : (
        <div ref={scroller} className="orb-scroll flex min-h-0 grow flex-col gap-2.5 overflow-y-auto px-4 pb-3 text-2xs leading-relaxed">
          {state.heard && (
            <p className="break-words text-ink">
              <span className="mr-2 font-mono text-2xs uppercase tracking-[0.1em] text-ink-lo">You</span>
              {state.heard}
            </p>
          )}
          {state.reply && (
            <p className="break-words text-ink-hi">
              <span className="mr-2 font-mono text-2xs uppercase tracking-[0.1em] text-accent">Brain</span>
              {state.reply}
            </p>
          )}
          {(!talking || state.status === 'error' || state.status === 'acting') && state.detail && (
            <p className={cx('break-words', state.status === 'error' ? 'text-negative' : 'text-ink-lo')}>{state.detail}</p>
          )}
        </div>
      )}

      <footer className="flex items-center justify-between gap-1 border-t border-hair px-2.5 py-2">
        {state.active ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onCommand({ kind: 'stop' });
            }}
          >
            <Square size={10} strokeWidth={2} className="fill-negative text-negative" aria-hidden />
            <span>Stop</span>
          </Button>
        ) : (
          <Button
            variant="accent"
            size="sm"
            onClick={() => {
              onCommand({ kind: 'start' });
            }}
          >
            <Mic size={12} strokeWidth={2} aria-hidden />
            <span>Start talking</span>
          </Button>
        )}

        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onCommand({ kind: 'chat-mode' });
            }}
          >
            <MessageSquare size={13} strokeWidth={1.75} aria-hidden />
            <span>Chat</span>
          </Button>
          <IconButton
            label="Open Brain"
            size="sm"
            onClick={() => {
              onCommand({ kind: 'open-app' });
            }}
          >
            <LayoutGrid size={14} strokeWidth={1.75} />
          </IconButton>
          <IconButton
            label="Stop and put the orb away"
            size="sm"
            onClick={() => {
              onCommand({ kind: 'dismiss' });
            }}
          >
            <X size={14} strokeWidth={1.75} />
          </IconButton>
        </div>
      </footer>
    </section>
  );
}
