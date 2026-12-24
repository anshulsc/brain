import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';

import { MorningIcon } from '@/components/icons/NavIcons';
import { deckFrom, readOn, readStreak } from '@/core/domain/morning';
import { lastDays, today } from '@/core/domain/events';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/**
 * The nudge on the Today screen, and the only path to the deck that a thumb
 * can take — the rail is desktop and the `G M` chord is a keyboard (CLAUDE.md
 * §5: nothing may be reachable by keyboard alone).
 *
 * It disappears once the deck is read, rather than turning into a green tick
 * that has to be scrolled past for the rest of the day. A ritual that nags
 * after it has been kept stops being a ritual and starts being a chore.
 */
export function MorningPrompt({
  nodes,
  events,
}: {
  nodes: readonly BrainNode[];
  events: readonly BrainEvent[];
}) {
  const deck = deckFrom(nodes);
  if (deck.length === 0) return null;

  const read = readOn(events, today());
  const streak = readStreak(events, lastDays(90));

  if (read) {
    return (
      <p className="flex items-center gap-2 text-2xs text-ink-faint">
        <Check size={12} strokeWidth={1.5} className="text-positive" aria-hidden />
        Cards read
        {streak > 1 && ` · ${String(streak)} mornings in a row`}
      </p>
    );
  }

  return (
    <Link
      to="/morning"
      className="group flex items-center gap-3 rounded-sm border border-hair border-l-2 border-l-accent bg-raised px-4 py-3.5 hover:border-soft transition-colors duration-(--duration-micro)"
    >
      <MorningIcon size={16} className="text-accent" />
      <span className="flex flex-col gap-0.5 min-w-0">
        <span className="text-sm text-ink-hi">Read the cards</span>
        <span className="text-2xs text-ink-faint">
          {deck.length} {deck.length === 1 ? 'card' : 'cards'} pinned
          {streak > 0 && ` · ${String(streak)}-morning streak to keep`}
        </span>
      </span>
      <ArrowRight
        size={14}
        strokeWidth={1.5}
        aria-hidden
        className="ml-auto shrink-0 text-ink-faint group-hover:text-accent transition-colors duration-(--duration-micro)"
      />
    </Link>
  );
}
