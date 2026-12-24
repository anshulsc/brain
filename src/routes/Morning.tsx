import { useMemo, useState } from 'react';
import { BookOpen, Pin } from 'lucide-react';
import { format } from 'date-fns';

import { useEvents, useNodes } from '@/core/data/queries';
import { useDeleteEvent, useLogEvent } from '@/core/data/mutations';
import { ToggleChip } from '@/components/ui/Chip';
import { Empty, ErrorState, Skeleton } from '@/components/ui/Feedback';
import { MorningDeck } from '@/features/morning/MorningDeck';
import { RecallQueue } from '@/features/morning/RecallQueue';
import { deckAreas, deckFrom, goalCardsTickId, readOn, readStreak, GOAL_CARDS_HABIT_ID } from '@/core/domain/morning';
import { eventWindowStart, lastDays, today } from '@/core/domain/events';
import { buildRecallQueue } from '@/core/domain/spacedRepetition';
import { haptic, toastError } from '@/core/state/toast';

/**
 * The morning cards.
 *
 * Psycho-Cybernetics' one durable instruction: read what you are aiming at
 * before the day starts aiming you. The deck is the pinned nodes; finishing it
 * writes a single habit tick.
 */
export default function Morning() {
  const nodes = useNodes();
  const events = useEvents({ since: eventWindowStart() });
  const log = useLogEvent();
  const remove = useDeleteEvent();
  const [tab, setTab] = useState<'cards' | 'recall'>('cards');

  const date = today();
  const deck = useMemo(() => deckFrom(nodes.data), [nodes.data]);
  const recall = useMemo(() => buildRecallQueue(nodes.data, date), [nodes.data, date]);
  const read = useMemo(() => readOn(events.data, date), [events.data, date]);
  const streak = useMemo(() => readStreak(events.data, lastDays(90)), [events.data]);

  const markRead = () => {
    haptic();
    log.mutate(
      {
        kind: 'habit_tick',
        date,
        nodeId: GOAL_CARDS_HABIT_ID,
        areas: deckAreas(deck),
        id: goalCardsTickId(date),
        meta: { cards: deck.length },
      },
      { onError: () => { toastError('Could not log the morning'); } },
    );
  };

  const undo = () => {
    remove.mutate(goalCardsTickId(date), {
      onError: () => { toastError('Could not undo'); },
    });
  };

  if (nodes.error) {
    return (
      <Page>
        <ErrorState message={nodes.error.message} />
      </Page>
    );
  }

  return (
    <Page>
      <header className="flex flex-col gap-3 mb-10 animate-rise">
        <p className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          {format(new Date(), 'EEEE')} morning
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <ToggleChip on={tab === 'cards'} icon={Pin} count={deck.length} onClick={() => { setTab('cards'); }}>
            Morning cards
          </ToggleChip>
          <ToggleChip on={tab === 'recall'} icon={BookOpen} count={recall.length} onClick={() => { setTab('recall'); }}>
            Recall queue
          </ToggleChip>
        </div>
        <h1 className="font-display text-3xl leading-[0.95]">
          {tab === 'cards' ? 'The cards' : 'Active recall'}
        </h1>
        <p className="text-sm text-ink-lo prose-col">
          {tab === 'recall'
            ? !nodes.hydrated
              ? 'Building the recall queue…'
              : recall.length === 0
                ? 'Nothing is due right now.'
                : 'Bring each idea back before revealing its context.'
            : !nodes.hydrated
              ? 'Reading the deck…'
              : deck.length === 0
                ? 'Nothing pinned yet.'
                : read
                  ? `Read today${streak > 1 ? ` · ${String(streak)} mornings in a row` : ''}.`
                  : `${String(deck.length)} ${deck.length === 1 ? 'card' : 'cards'} to re-read.`}
        </p>
      </header>

      {!nodes.hydrated ? (
        <div className="flex flex-col gap-6">
          <Skeleton className="h-[19rem] w-full rounded-sm" />
          <Skeleton className="h-4 w-32 mx-auto rounded-xs" />
        </div>
      ) : tab === 'recall' ? (
        <RecallQueue nodes={nodes.data} date={date} />
      ) : deck.length === 0 ? (
        <Empty
          icon={<Pin />}
          title="Pin what you are aiming at, and it lands here"
          action={
            <p className="text-xs text-ink-faint max-w-[46ch]">
              Open any node — a project, an application, an idea — and pin it. The pinned
              nodes become the deck you re-read each morning.
            </p>
          }
        />
      ) : (
        <MorningDeck deck={deck} read={read} streak={streak} onRead={markRead} onUndo={undo} />
      )}
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-[52rem] px-6 md:px-10 py-10 md:py-14">{children}</div>
  );
}
