import { addDays, eachDayOfInterval, endOfMonth, max, startOfMonth, subDays } from 'date-fns';

import type { WidgetSnapshot, WidgetTint, WidgetTree } from '@/core/desktop/widgetsBridge';
import { indexTicks, isDue, isoDay, isTicked, streak } from '@/core/domain/events';
import { buildGarden } from '@/core/domain/garden';
import { deckFrom } from '@/core/domain/morning';
import { entriesOnDay, type CalendarEntry } from '@/features/calendar/lib/entries';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/** Widgets stay right for this long if Brain is not opened again. */
export const WIDGET_DAYS = 7;
const MOST = 40;
const TINTS = 3;
/** A note stays fresh in the garden for a week. */
const FRESH_MS = 7 * 86_400_000;

/** The widgets read whole seconds only. */
const time = (at: Date): string => `${at.toISOString().slice(0, 19)}Z`;

const noon = (date: string): Date => new Date(`${date}T12:00:00`);

/** The days the widgets show: this month, and always a full week ahead. */
export function widgetRange(date: string): { first: Date; last: Date } {
  const from = noon(date);
  return { first: startOfMonth(from), last: max([endOfMonth(from), addDays(from, WIDGET_DAYS - 1)]) };
}

const tint = (entry: CalendarEntry): WidgetTint => entry.source === 'brain'
  ? { area: entry.item.area, color: null }
  : { area: null, color: entry.colorToken.startsWith('#') ? entry.colorToken : null };

/** One decimal is finer than a widget can show, and a third of the size. */
const short = (value: number): number => Math.round(value * 10) / 10;

/** The real garden, tree by tree, so the widget draws the same one. */
export function widgetGarden(nodes: readonly BrainNode[], date: string): WidgetTree[] {
  const since = noon(date).getTime() - FRESH_MS;
  return buildGarden(nodes).plots.map(({ area, x, y, branches, fruit }) => ({
    area,
    total: fruit.length,
    fresh: fruit.filter((note) => note.at >= since).length,
    wood: branches.flatMap((b) => [b.x1 - x, b.y1 - y, b.cx - x, b.cy - y, b.x2 - x, b.y2 - y, b.width].map(short)),
    fruit: fruit.flatMap((note) => [short(note.x - x), short(note.y - y), short(note.r), Number(note.at >= since)]),
  }));
}

export function widgetSnapshot({ date, nodes, events, entries, garden, inbox }: {
  /** The first day, `yyyy-MM-dd`. */
  date: string;
  nodes: readonly BrainNode[];
  events: readonly BrainEvent[];
  entries: readonly CalendarEntry[];
  garden: WidgetTree[];
  inbox: number;
}): WidgetSnapshot {
  const ticks = indexTicks(events);
  const habits = nodes.filter((node) => node.type === 'habit' && !node.archived);
  const first = noon(date);
  const range = widgetRange(date);
  return {
    days: Array.from({ length: WIDGET_DAYS }, (_, index) => {
      const day = addDays(first, index);
      const iso = isoDay(day);
      return {
        date: iso,
        items: entriesOnDay(entries, day)
          .slice(0, MOST)
          .map((entry) => ({
            title: entry.title.slice(0, 200),
            start: entry.allDay ? null : time(entry.start),
            end: entry.allDay ? null : time(entry.end),
            ...tint(entry),
          })),
        habits: habits
          .filter((habit) => isDue(habit, day))
          .slice(0, MOST)
          .map((habit) => ({
            title: habit.title.slice(0, 200),
            area: habit.areas[0] ?? null,
            done: isTicked(ticks, habit.id, iso),
            week: Array.from({ length: 7 }, (_, back) => {
              const past = subDays(day, 6 - back);
              return isDue(habit, past) ? isTicked(ticks, habit.id, isoDay(past)) : null;
            }),
            streak: streak(ticks, habit, day),
          })),
      };
    }),
    marks: eachDayOfInterval({ start: range.first, end: range.last }).flatMap((day) => {
      const tints = new Map(entriesOnDay(entries, day).map(tint).map((one) => [JSON.stringify(one), one]));
      return tints.size > 0 ? [{ date: isoDay(day), tints: [...tints.values()].slice(0, TINTS) }] : [];
    }),
    garden,
    cards: deckFrom(nodes).slice(0, MOST).map((card) => ({ title: card.title.slice(0, 200), summary: (card.summary ?? '').slice(0, 400) })),
    inbox,
  };
}
