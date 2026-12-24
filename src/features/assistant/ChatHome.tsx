import { memo, useMemo } from 'react';
import { CalendarClock, Compass, CornerUpLeft, Inbox, Link2, type LucideIcon } from 'lucide-react';

import { useCaptures, useNodes } from '@/core/data/queries';
import { formatRelative } from '@/core/utils/dates';
import { useAssistantStore } from '@/features/assistant/core/store';
import { DUE_DAYS, dueWithin } from '@/features/assistant/core/tools';

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Still up?';
  if (hour < 12) return 'Good morning.';
  return hour < 18 ? 'Good afternoon.' : 'Good evening.';
}

function Starter({
  icon: Icon,
  label,
  note,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  note?: string | undefined;
  onClick: () => void;
}) {
  return (
    <li className="border-t border-hair">
      <button
        type="button"
        onClick={onClick}
        className="press group -mx-2 flex min-h-10 w-[calc(100%+var(--spacing)*4)] items-center gap-3 rounded-xs px-2 text-left text-sm text-ink hover:bg-raised hover:text-ink-hi"
      >
        <Icon size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint group-hover:text-ink-lo" aria-hidden />
        <span className="min-w-0 grow truncate">{label}</span>
        {note !== undefined && <span className="tnum shrink-0 text-2xs text-ink-lo">{note}</span>}
      </button>
    </li>
  );
}

/** A new conversation: what is waiting right now, and a question for each. */
export const ChatHome = memo(function ChatHome({
  onDraft,
  onSubmit,
  onOpen,
}: {
  onDraft: (text: string) => void;
  onSubmit: (text: string) => void;
  onOpen: (conversationId: string) => void;
}) {
  const nodes = useNodes();
  const captures = useCaptures({ untriagedOnly: true });
  const last = useAssistantStore((state) => state.conversations[0]);
  // The same list the assistant reads for this question, so the number and its answer agree.
  const due = useMemo(() => dueWithin(nodes.data, DUE_DAYS).length, [nodes.data]);
  const waiting = captures.data.length;

  return (
    <div className="surface from-below flex grow flex-col justify-end gap-6 pb-2 pt-8">
      <div className="flex flex-col gap-1.5">
        <p className="font-display text-xl leading-tight text-ink-hi">{greeting()}</p>
        <p className="text-xs text-ink-lo">
          Ask about your notes, tell it what to change, or type <kbd className="font-mono text-ink">/</kbd> for skills.
        </p>
      </div>
      <ul className="flex flex-col">
        <Starter
          icon={CalendarClock}
          label="What is due this week?"
          note={nodes.hydrated ? (due === 0 ? 'nothing' : String(due)) : undefined}
          onClick={() => { onSubmit('What is due this week?'); }}
        />
        <Starter
          icon={Inbox}
          label="Sort my inbox"
          note={captures.hydrated ? (waiting === 0 ? 'empty' : `${String(waiting)} waiting`) : undefined}
          onClick={() => { onSubmit('Sort my inbox: suggest a type and area for each capture'); }}
        />
        <Starter
          icon={Compass}
          label="Which projects have no next step?"
          onClick={() => { onSubmit('Which projects have no next step?'); }}
        />
        <Starter icon={Link2} label="File a link" onClick={() => { onDraft('File this link: '); }} />
        {last && (
          <Starter
            icon={CornerUpLeft}
            label={`Back to “${last.title}”`}
            note={formatRelative(last.updatedAt)}
            onClick={() => { onOpen(last.id); }}
          />
        )}
      </ul>
    </div>
  );
});
