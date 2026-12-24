import { useEffect, useMemo, useRef } from 'react';
import { addDays, formatISO, startOfDay } from 'date-fns';

import { useCaptures, useEvents, useNodes } from '@/core/data/queries';
import { widgetsBridge, type WidgetSnapshot } from '@/core/desktop/widgetsBridge';
import { projectCalendarOverlay } from '@/core/domain/calendarOverlay';
import { eventWindowStart } from '@/core/domain/events';
import { log } from '@/core/utils/log';
import { calendarEntries } from '@/features/calendar/lib/entries';
import { useCalendar } from '@/features/calendar/lib/useCalendar';
import { useToday } from '@/hooks/useNow';
import { widgetGarden, widgetRange, widgetSnapshot } from './snapshot';

/** Long enough that a run of ticks or edits becomes one redraw. */
const SETTLE_MS = 1_500;
/** Google never says when something changes, and the widgets show while Brain is in the background. */
const REREAD_MS = 15 * 60_000;

function publish(snapshot: WidgetSnapshot | null): void {
  widgetsBridge().publish(snapshot).catch((error: unknown) => { log.warn('widgets not updated', { error }); });
}

/** Renders nothing; keeps the Mac widgets in step with Brain (ADR 0017). */
export function WidgetSync() {
  const date = useToday();
  const nodes = useNodes();
  const events = useEvents({ since: eventWindowStart() });
  const captures = useCaptures({ untriagedOnly: true });
  const range = useMemo(() => {
    const { first, last } = widgetRange(date);
    return { start: formatISO(startOfDay(first)), end: formatISO(startOfDay(addDays(last, 1))) };
  }, [date]);
  const { snapshot: calendar, loading, refresh } = useCalendar(range);
  useEffect(() => {
    const timer = window.setInterval(() => { void refresh(); }, REREAD_MS);
    return () => { window.clearInterval(timer); };
  }, [refresh]);

  const ready = nodes.hydrated && events.hydrated && captures.hydrated && !loading;
  const inbox = captures.data.length;
  // Growing it costs more than the rest together, and a ticked habit does not change it.
  const garden = useMemo(() => widgetGarden(nodes.data, date), [nodes.data, date]);
  const snapshot = useMemo(() => {
    if (!ready) return null;
    const overlay = projectCalendarOverlay(nodes.data, range, { filter: { sessions: false, rituals: false } });
    return widgetSnapshot({ date, nodes: nodes.data, events: events.data, entries: calendarEntries(calendar?.events ?? [], overlay, calendar?.calendars), garden, inbox });
  }, [ready, nodes.data, events.data, garden, inbox, calendar, date, range]);

  const sent = useRef('');
  useEffect(() => {
    if (!snapshot) return;
    const next = JSON.stringify(snapshot);
    if (next === sent.current) return;
    const timer = window.setTimeout(() => {
      sent.current = next;
      publish(snapshot);
    }, SETTLE_MS);
    return () => { window.clearTimeout(timer); };
  }, [snapshot]);

  // Leaving the signed-in app takes the day off the desktop too. Closing the window does not.
  useEffect(() => () => { publish(null); }, []);

  return null;
}
