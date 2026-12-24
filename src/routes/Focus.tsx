import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  CalendarClock,
  GraduationCap,
  Inbox,
  ScrollText,
  Users,
  type LucideIcon,
} from 'lucide-react';

import { useCaptures, useEvents, useNodes } from '@/core/data/queries';
import { daysUntil } from '@/core/utils/dates';
import { eventWindowStart } from '@/core/domain/events';
import { findStalled } from '@/core/domain/review';
import type { BrainEvent } from '@/types/event';
import type { BrainNode, NodeType } from '@/types/node';

/**
 * Focus modes.
 *
 * The Library answers "where is that thing". These answer "what do I do next",
 * which is a different question and needs a different shape: one node type,
 * arranged the way that type is actually worked on, with the deadline or the
 * next action in the position the eye lands on first.
 *
 * Each card carries a live count and one line of state, so this page is worth
 * looking at even when you do not click through.
 */
interface Mode {
  to: string;
  title: string;
  lede: string;
  icon: LucideIcon;
  /** The live line under the title. */
  state: (ctx: Ctx) => string;
  count: (ctx: Ctx) => number;
}

interface Ctx {
  nodes: BrainNode[];
  events: BrainEvent[];
  untriaged: number;
}

const of = (nodes: BrainNode[], type: NodeType) => nodes.filter((n) => n.type === type);

const soonest = (nodes: BrainNode[]): number | null => {
  let best: number | null = null;
  for (const n of nodes) {
    const d = typeof n.fields.deadline === 'string' ? daysUntil(n.fields.deadline) : null;
    if (d !== null && d >= 0 && (best === null || d < best)) best = d;
  }
  return best;
};

const MODES: readonly Mode[] = [
  {
    to: '/focus/applications',
    title: 'Applications',
    lede: 'Deadlines, paperwork, outcomes.',
    icon: GraduationCap,
    count: (c) => of(c.nodes, 'application').length,
    state: (c) => {
      const days = soonest(of(c.nodes, 'application'));
      if (days === null) return 'No dated deadline ahead.';
      if (days === 0) return 'One closes today.';
      return `Next closes in ${String(days)} days.`;
    },
  },
  {
    to: '/focus/professors',
    title: 'People & Outreach',
    lede: 'Contacts to reach out to and replies to track.',
    icon: Users,
    count: (c) => of(c.nodes, 'person').length,
    state: (c) => {
      const people = of(c.nodes, 'person');
      const cold = people.filter(
        (n) => n.fields.replied !== true && n.fields.formSubmitted !== true && !n.fields.lastContactAt,
      ).length;
      if (people.length === 0) return 'Nobody here yet.';
      return cold === 0 ? 'Everyone has been contacted.' : `${String(cold)} not contacted.`;
    },
  },
  {
    to: '/focus/reading',
    title: 'To read',
    lede: 'Papers, books, articles, saved links.',
    icon: BookOpen,
    count: (c) =>
      c.nodes.filter((n) => n.type === 'paper' || n.type === 'book' || n.type === 'link' || n.type === 'watch')
        .length,
    state: (c) => {
      const open = c.nodes.filter(
        (n) => n.status === 'reading' || n.status === 'watching' || n.status === 'revisiting',
      ).length;
      return open === 0 ? 'Nothing part-read.' : `${String(open)} open right now.`;
    },
  },
  {
    to: '/focus/week',
    title: 'The week',
    lede: 'The shape a normal week is meant to have.',
    icon: CalendarClock,
    count: (c) => of(c.nodes, 'ritual').length,
    state: (c) => {
      const n = of(c.nodes, 'ritual').length;
      return n === 0 ? 'No plan yet.' : `${String(n)} blocks across seven days.`;
    },
  },
  {
    to: '/inbox',
    title: 'Inbox',
    lede: 'Everything captured, waiting to become something.',
    icon: Inbox,
    count: (c) => c.untriaged,
    state: (c) => (c.untriaged === 0 ? 'Empty. Rare and good.' : `${String(c.untriaged)} to sort.`),
  },
  {
    to: '/review',
    title: 'Review',
    lede: 'What the week actually was, in numbers you can check.',
    icon: ScrollText,
    // The tally is what has gone quiet, not what exists — a review is only
    // worth opening when it can tell you something you had not noticed.
    count: (c) => findStalled(c.nodes, c.events).length,
    state: (c) => {
      const stalled = findStalled(c.nodes, c.events);
      const worst = stalled[0];
      if (!worst) return 'Nothing has stalled.';
      return `${String(worst.days)} days since "${worst.node.title}" moved.`;
    },
  },
];

export default function Focus() {
  const nodes = useNodes();
  const captures = useCaptures({ untriagedOnly: true });
  const events = useEvents({ since: eventWindowStart() });

  const ctx = useMemo<Ctx>(
    () => ({ nodes: nodes.data, events: events.data, untriaged: captures.data.length }),
    [nodes.data, events.data, captures.data.length],
  );

  return (
    <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-3 mb-10 animate-rise">
        <h1 className="font-display text-2xl leading-none">Focus</h1>
      </header>

      <ul className="grid gap-3 sm:grid-cols-2">
        {MODES.map((mode) => (
          <li key={mode.to}>
            <Link
              to={mode.to}
              className="group flex items-start gap-4 h-full rounded-xs border border-hair p-4 hover:border-soft hover:bg-raised transition-colors duration-(--duration-micro)"
            >
              <mode.icon
                size={18}
                strokeWidth={1.5}
                aria-hidden
                className="shrink-0 mt-0.5 text-ink-faint group-hover:text-accent transition-colors duration-(--duration-micro)"
              />
              <div className="flex flex-col gap-1 min-w-0 grow">
                <span className="flex items-baseline gap-2">
                  <span className="text-md text-ink-hi">{mode.title}</span>
                  <span className="tnum font-mono text-2xs text-ink-faint">{mode.count(ctx)}</span>
                </span>
                <span className="text-xs text-ink-lo">{mode.lede}</span>
                <span className="text-2xs text-ink-faint mt-1">{mode.state(ctx)}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
