/**
 * The morning deck — Psycho-Cybernetics' goal cards, as a surface.
 *
 * The practice is to re-read what you are aiming at every morning, before the
 * day starts making the decisions for you. The mechanism here is deliberately
 * thin, because the discipline is the user's, not the app's:
 *
 *  - the deck is the pinned nodes, in a stable order;
 *  - reading it writes one habit tick, so the streak, the heatmap and the
 *    review counts all come from machinery that already exists.
 *
 * `pinned` was in the schema from the start and drove nothing. It now means
 * exactly one thing — this is a card I re-read each morning — so there is still
 * one fact in one home (CLAUDE.md §Data).
 */
import type { BrainNode, Priority } from '@/types/node';
import type { BrainEvent } from '@/types/event';
import { tickId } from '@/core/domain/events';

/** The habit the deck ticks. Deterministic, so the tick id is too, and a
 *  double tap across two tabs overwrites rather than duplicating. */
export const GOAL_CARDS_HABIT_ID = 'habit_goal_cards';

export const goalCardsTickId = (date: string): string => tickId(GOAL_CARDS_HABIT_ID, date);

/** High first: on a morning with eight cards, the order is the argument. */
const RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
const rankOf = (n: BrainNode): number => (n.priority ? RANK[n.priority] : 3);

/**
 * The deck: every pinned, unarchived node, ordered by priority and then by
 * title so it reads the same way every morning. A deck that reshuffles is a
 * deck you skim instead of read.
 */
export function deckFrom(nodes: readonly BrainNode[]): BrainNode[] {
  return nodes
    .filter((n) => n.pinned && !n.archived)
    .sort((a, b) => rankOf(a) - rankOf(b) || a.title.localeCompare(b.title));
}

/** Whether the deck has been read on `date`. */
export function readOn(events: readonly BrainEvent[], date: string): boolean {
  const id = goalCardsTickId(date);
  return events.some((e) => e.id === id);
}

/** The areas a tick should carry: everything the deck touches, deduped, so the
 *  event lands on the right area filters on the timeline. */
export function deckAreas(deck: readonly BrainNode[]): BrainNode['areas'] {
  const seen = new Set<string>();
  const out: BrainNode['areas'] = [];
  for (const node of deck) {
    for (const area of node.areas) {
      if (seen.has(area)) continue;
      seen.add(area);
      out.push(area);
    }
  }
  return out;
}

/**
 * How many mornings in a row up to and including `today` the deck was read.
 *
 * Reading it today is not required for a streak to be alive — at 7am you have
 * not read it yet, and showing "0" then would be a lie about yesterday. So the
 * count starts at today when today is done, and at yesterday otherwise.
 */
export function readStreak(
  events: readonly BrainEvent[],
  days: readonly string[],
): number {
  if (days.length === 0) return 0;
  const read = new Set(
    events.filter((e) => e.nodeId === GOAL_CARDS_HABIT_ID).map((e) => e.date),
  );
  let count = 0;
  const start = read.has(days[0] ?? '') ? 0 : 1;
  for (let i = start; i < days.length; i++) {
    if (!read.has(days[i] ?? '')) break;
    count++;
  }
  return count;
}
