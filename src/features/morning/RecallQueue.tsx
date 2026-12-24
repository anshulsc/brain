import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Maximize2 } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { Button } from '@/components/ui/Button';
import { AreaChip, KeyHint } from '@/components/ui/Chip';
import { Empty } from '@/components/ui/Feedback';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { useLogEvent, useUpdateNode } from '@/core/data/mutations';
import {
  buildRecallQueue,
  previewNextIntervals,
  reviewCard,
  writeSpacedRepetitionFields,
  RECALL_RATINGS,
  type RecallQueueItem,
  type RecallRating,
} from '@/core/domain/spacedRepetition';
import { openNode } from '@/core/state/ui';
import { haptic, toastError } from '@/core/state/toast';
import type { BrainNode } from '@/types/node';

const RATING_LABEL: Record<RecallRating, string> = {
  again: 'Again',
  hard: 'Hard',
  good: 'Good',
  easy: 'Easy',
};

export function RecallQueue({
  nodes,
  date,
}: {
  nodes: readonly BrainNode[];
  date: string;
}) {
  const queue = useMemo(() => buildRecallQueue(nodes, date), [nodes, date]);
  const update = useUpdateNode();
  const log = useLogEvent();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const rate = useCallback(
    async (item: RecallQueueItem, rating: RecallRating) => {
      if (savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      const next = reviewCard(item.state, rating, date);
      try {
        await Promise.all([
          update.mutateAsync({
            id: item.node.id,
            type: item.node.type,
            patch: { fields: writeSpacedRepetitionFields(item.node.fields, next) },
          }),
          log.mutateAsync({
            kind: 'reflection',
            date,
            nodeId: item.node.id,
            areas: item.node.areas,
            note: `Active recall: ${RATING_LABEL[rating]}`,
            meta: {
              recall: true,
              rating,
              reps: next.reps,
              intervalDays: next.intervalDays,
              easeFactor: next.easeFactor,
              nextReviewAt: next.nextReviewAt,
            },
          }),
        ]);
        haptic();
      } catch {
        toastError('Could not save that recall rating');
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [date, log, update],
  );

  if (queue.length === 0) {
    return (
      <Empty
        icon={<BookOpen strokeWidth={1.5} />}
        title="Nothing due for recall"
        action={
          <p className="max-w-[46ch] text-xs text-ink-faint">
            Notes, ideas, books and papers join after their scheduled review date. New cards
            appear five at a time.
          </p>
        }
      />
    );
  }

  const item = queue[0];
  if (!item) return null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-4 text-2xs text-ink-faint">
        <span>{queue.length} remaining</span>
        <span>{item.state ? `${String(item.state.reps)} successful reviews` : 'New card'}</span>
      </div>
      <RecallCard
        key={item.node.id}
        item={item}
        date={date}
        saving={saving}
        onRate={(rating) => rate(item, rating)}
      />
    </div>
  );
}

function RecallCard({
  item,
  date,
  saving,
  onRate,
}: {
  item: RecallQueueItem;
  date: string;
  saving: boolean;
  onRate: (rating: RecallRating) => Promise<void>;
}) {
  const [revealed, setRevealed] = useState(false);
  const { node, state } = item;
  const previews = useMemo(() => previewNextIntervals(state, date), [state, date]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (!revealed && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        setRevealed(true);
        return;
      }
      if (!revealed || saving) return;
      const index = Number(event.key) - 1;
      const rating = RECALL_RATINGS[index];
      if (!rating) return;
      event.preventDefault();
      void onRate(rating);
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); };
  }, [onRate, revealed, saving]);

  const dueLabel = item.isNew
    ? 'New'
    : item.overdueDays > 0
      ? `${String(item.overdueDays)}d overdue`
      : 'Due today';

  return (
    <>
      <article className="flex min-h-[19rem] flex-col gap-5 rounded-sm border border-hair bg-raised px-6 py-7 md:px-9 md:py-9">
        <div className="flex flex-wrap items-center gap-2">
          <TypeBadge type={node.type} size="sm" />
          {node.areas.map((area) => <AreaChip key={area} area={area} />)}
          <span className="ml-auto text-2xs text-ink-faint">{dueLabel}</span>
        </div>

        <h2 className="font-display text-2xl leading-[1.05] text-ink-hi text-balance md:text-3xl">
          {node.title}
        </h2>

        {revealed ? (
          <div className="flex max-h-[26rem] flex-col gap-3 overflow-y-auto pr-1" aria-live="polite">
            {node.summary && <p className="text-sm text-ink prose-col">{node.summary}</p>}
            {node.body ? (
              <Markdown source={node.body} className="text-ink-lo" />
            ) : !node.summary ? (
              <p className="text-sm text-ink-faint">No context written on this card yet.</p>
            ) : null}
          </div>
        ) : (
          <div className="flex grow flex-col items-start justify-center gap-3">
            <p className="text-sm text-ink-lo">Recall the key idea before revealing the context.</p>
            <Button variant="accent" onClick={() => { setRevealed(true); }}>
              Show context
              <KeyHint compact>Space</KeyHint>
            </Button>
          </div>
        )}

        <button
          type="button"
          onClick={() => { openNode(node.id); }}
          className="mt-auto inline-flex items-center gap-1.5 self-start text-2xs text-ink-faint transition-colors hover:text-accent"
        >
          <Maximize2 size={11} strokeWidth={1.5} aria-hidden />
          Open the record
        </button>
      </article>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Recall rating">
        {RECALL_RATINGS.map((rating, index) => (
          <Button
            key={rating}
            variant={rating === 'good' ? 'accent' : 'quiet'}
            disabled={!revealed || saving}
            onClick={() => { void onRate(rating); }}
            className="flex-col h-auto min-h-14 py-2"
          >
            <span className="flex items-center gap-2">
              {RATING_LABEL[rating]}
              <KeyHint compact>{index + 1}</KeyHint>
            </span>
            <span className="text-2xs font-normal opacity-75">in {previews[rating]}d</span>
          </Button>
        ))}
      </div>
      <p className="text-center text-2xs text-ink-faint">
        {revealed ? 'Rate with 1–4. Your rating schedules the next review.' : 'Reveal the context to rate this card.'}
      </p>
    </>
  );
}
