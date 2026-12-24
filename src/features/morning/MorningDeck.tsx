import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Maximize2 } from 'lucide-react';

import { AreaChip, KeyHint, PriorityPill, StatusPill } from '@/components/ui/Chip';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { Button, IconButton } from '@/components/ui/Button';
import { Markdown } from '@/components/Markdown';
import { AREA_COLOR } from '@/core/domain/areas';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

/**
 * One card at a time, the way the practice is actually done: you do not scan a
 * list of goals, you look at one and let it land before turning to the next.
 *
 * Motion is a cross-fade and a 6px lift, not a slide — DESIGN.md §5 caps
 * translation at 8px, and a deck that swooshes is a deck that draws attention
 * to the deck. A swipe still tracks as a swipe because the gesture advances the
 * card; only the transition is restrained.
 */
export function MorningDeck({
  deck,
  read,
  streak,
  onRead,
  onUndo,
}: {
  deck: BrainNode[];
  read: boolean;
  streak: number;
  onRead: () => void;
  onUndo: () => void;
}) {
  const [i, setI] = useState(0);
  const [phase, setPhase] = useState(0);
  const touch = useRef<{ x: number; y: number } | null>(null);

  // The end panel is a card of its own — reaching it is what "I got to the end"
  // means, and the tick lives there rather than floating over every card.
  const last = deck.length;
  const atEnd = i >= last;

  const go = useCallback(
    (delta: number) => {
      setI((cur) => {
        const next = Math.max(0, Math.min(last, cur + delta));
        if (next !== cur) setPhase((p) => p + 1);
        return next;
      });
    },
    [last],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); };
  }, [go]);

  /** Horizontal swipes advance; vertical ones are the page scrolling. */
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touch.current = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current;
    const t = e.changedTouches[0];
    touch.current = null;
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(t.clientY - start.y)) return;
    go(dx < 0 ? 1 : -1);
  };

  const card = deck[i];

  return (
    <div className="flex flex-col gap-6">
      <div
        className="relative"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        aria-live="polite"
      >
        {/* `key` on the phase is the cross-fade: React swaps the subtree and the
            entrance animation runs once per turn of the card. */}
        <div key={phase} className="animate-rise">
          {card ? <Card node={card} /> : <EndPanel read={read} streak={streak} onRead={onRead} onUndo={onUndo} />}
        </div>
      </div>

      <div className="flex items-center justify-between gap-4">
        <IconButton label="Previous card" onClick={() => { go(-1); }} disabled={i === 0}>
          <ArrowLeft size={16} strokeWidth={1.5} />
        </IconButton>

        <div className="flex items-center gap-1.5" role="tablist" aria-label="Cards">
          {deck.map((n, index) => (
            <button
              key={n.id}
              type="button"
              role="tab"
              aria-selected={index === i}
              aria-label={`Card ${String(index + 1)}: ${n.title}`}
              onClick={() => { setI(index); setPhase((p) => p + 1); }}
              className={cx(
                'size-2 rounded-full transition-colors duration-(--duration-micro)',
                index === i ? 'bg-accent' : 'bg-hair hover:bg-soft',
              )}
            />
          ))}
          <button
            type="button"
            role="tab"
            aria-selected={atEnd}
            aria-label="The end of the deck"
            onClick={() => { setI(last); setPhase((p) => p + 1); }}
            className={cx(
              'size-2 rounded-full border transition-colors duration-(--duration-micro)',
              atEnd ? 'bg-accent border-accent' : 'border-hair hover:border-soft',
            )}
          />
        </div>

        <IconButton label="Next card" onClick={() => { go(1); }} disabled={atEnd}>
          <ArrowRight size={16} strokeWidth={1.5} />
        </IconButton>
      </div>

      <p className="text-2xs text-ink-faint text-center">
        {atEnd ? `${String(deck.length)} cards` : `${String(i + 1)} of ${String(deck.length)}`}
        <span className="hidden md:inline">
          {' · '}
          <KeyHint>←</KeyHint> <KeyHint>→</KeyHint> to turn
        </span>
        <span className="md:hidden"> · swipe to turn</span>
      </p>
    </div>
  );
}

function Card({ node }: { node: BrainNode }) {
  const area = node.areas[0];
  return (
    <article
      className="flex flex-col gap-5 rounded-sm border border-hair border-l-2 bg-raised px-6 py-7 md:px-9 md:py-10 min-h-[19rem]"
      style={{ borderLeftColor: area ? AREA_COLOR[area] : 'var(--color-hair)' }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <TypeBadge type={node.type} size="sm" />
        {node.areas.map((a) => (
          <AreaChip key={a} area={a} />
        ))}
        {node.priority && <PriorityPill priority={node.priority} />}
        {node.status && <StatusPill status={node.status} />}
      </div>

      <h2 className="font-display text-2xl md:text-3xl leading-[1.05] text-ink-hi text-balance">
        {node.title}
      </h2>

      {node.summary && <p className="text-sm text-ink prose-col">{node.summary}</p>}
      {node.body && <Markdown source={node.body} className="text-ink-lo" />}

      <button
        type="button"
        onClick={() => { openNode(node.id); }}
        className="mt-auto inline-flex items-center gap-1.5 self-start text-2xs text-ink-faint hover:text-accent transition-colors duration-(--duration-micro)"
      >
        <Maximize2 size={11} strokeWidth={1.5} aria-hidden />
        Open the record
      </button>
    </article>
  );
}

function EndPanel({
  read,
  streak,
  onRead,
  onUndo,
}: {
  read: boolean;
  streak: number;
  onRead: () => void;
  onUndo: () => void;
}) {
  return (
    <article className="flex flex-col items-center justify-center gap-5 rounded-sm border border-hair bg-raised px-6 py-7 md:py-10 min-h-[19rem] text-center">
      <h2 className="font-display text-2xl md:text-3xl leading-[1.05] text-ink-hi text-balance">
        {read ? 'Read for today' : 'That is the deck'}
      </h2>
      <p className="text-sm text-ink-lo max-w-[46ch]">
        {read
          ? streak > 1
            ? `${String(streak)} mornings in a row.`
            : 'Logged. The streak starts tomorrow.'
          : 'Mark it read and the morning is on the record — streak, heatmap and all.'}
      </p>
      {read ? (
        <Button variant="ghost" size="sm" onClick={onUndo}>
          Undo
        </Button>
      ) : (
        <Button variant="accent" size="lg" onClick={onRead}>
          <Check size={16} strokeWidth={1.5} aria-hidden />
          I have read them
        </Button>
      )}
    </article>
  );
}
