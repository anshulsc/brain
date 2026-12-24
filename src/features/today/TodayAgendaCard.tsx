import { useMemo } from 'react';
import { addDays, formatISO } from 'date-fns';
import { ArrowUpRight, CalendarDays, Play, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { IconButton } from '@/components/ui/Button';
import { SkeletonRows } from '@/components/ui/Feedback';
import { projectCalendarOverlay } from '@/core/domain/calendarOverlay';
import { isTimeable, startSession, useSession } from '@/core/state/session';
import { openNode } from '@/core/state/ui';
import { useCalendar } from '@/features/calendar/lib/useCalendar';
import { useToday } from '@/hooks/useNow';
import { calendarEntries, entriesOnDay, entryTime, linkedBrainNodeId, type CalendarEntry } from '@/features/calendar/lib/entries';
import type { BrainNode } from '@/types/node';

export function TodayAgendaCard({ nodes, hydrated }: {
  nodes: readonly BrainNode[];
  hydrated: boolean;
}) {
  const desktop = import.meta.env.VITE_DESKTOP === 'true';
  const date = useToday();
  const today = useMemo(() => new Date(`${date}T00:00:00`), [date]);
  const range = useMemo(() => ({ start: formatISO(today), end: formatISO(addDays(today, 1)) }), [today]);
  const { snapshot, loading, refreshing, error, refresh } = useCalendar(range, desktop);
  const running = useSession((state) => state.running);
  const overlay = useMemo(() => projectCalendarOverlay(nodes, range, {
    filter: { sessions: false },
  }), [nodes, range]);
  const entries = useMemo(() => calendarEntries(snapshot?.events ?? [], overlay, snapshot?.calendars), [overlay, snapshot]);
  const agenda = useMemo(() => entriesOnDay(entries, today), [entries, today]);

  return (
    <section aria-labelledby="today-agenda-h" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h2 id="today-agenda-h" className="flex items-center gap-2 text-2xs uppercase tracking-[0.14em] text-ink-lo">
          <CalendarDays size={13} aria-hidden /> Today’s agenda
        </h2>
        <div className="flex items-center gap-2">
          {desktop && <IconButton size="sm" label={refreshing ? 'Refreshing today’s events' : 'Refresh today’s events'} disabled={refreshing} onClick={() => { void refresh(); }}><RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} aria-hidden /></IconButton>}
          <Link to="/calendar" className="text-2xs text-ink-faint transition-colors duration-(--duration-micro) hover:text-accent">Calendar →</Link>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-negative">Brain items are available, but native events could not be read: {error}</p>}
      {snapshot && snapshot.warnings.length > 0 && <p role="alert" className="text-xs text-warning">{snapshot.warnings.join(' · ')}</p>}
      {!hydrated || (desktop && loading && !snapshot) ? <SkeletonRows rows={3} /> : agenda.length === 0 ? (
        <p className="py-3 text-sm text-ink-faint">Nothing due or scheduled today. The day is open.</p>
      ) : (
        <ul className="flex flex-col">
          {agenda.map((entry) => {
            const linkedId = entry.source === 'brain' ? entry.item.nodeId : linkedBrainNodeId(entry.event);
            const linkedNode = linkedId ? nodes.find((node) => node.id === linkedId) : undefined;
            const focusNode = linkedNode && isTimeable(linkedNode.type) ? linkedNode : undefined;
            const focusing = focusNode !== undefined && running?.nodeId === focusNode.id;
            const focusDisabled = focusNode === undefined || focusing || (running !== null && !focusing);
            return (
              <li key={`${entry.key}:${entry.date}`} className="flex items-center gap-3 border-b border-hair py-3 last:border-b-0">
                <AgendaEntryLink entry={entry} day={today} linkedNode={linkedNode} />
                {focusNode && <button
                  type="button"
                  disabled={focusDisabled}
                  title={focusing ? 'Focus session in progress' : running ? `Already timing “${running.title}”` : `Start focusing on ${focusNode.title}`}
                  onClick={() => { startSession(focusNode.id, focusNode.title); }}
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xs border border-hair px-2 text-2xs text-ink-lo transition-colors duration-(--duration-micro) hover:border-soft hover:text-ink-hi disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play size={10} fill="currentColor" aria-hidden /> {focusing ? 'In focus' : 'Start Focus'}
                </button>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function AgendaEntryLink({ entry, day, linkedNode }: { entry: CalendarEntry; day: Date; linkedNode: BrainNode | undefined }) {
  const content = <>
    <span className="mt-0.5 w-24 shrink-0 text-xs text-ink-lo tabular-nums">{entryTime(entry, day)}</span>
    <span className="mt-0.5 h-8 w-[3px] shrink-0 rounded-full" style={{ backgroundColor: entry.colorToken }} aria-hidden />
    <span className="min-w-0 grow">
      <span className="block truncate text-sm text-ink-hi">{entry.title}</span>
      <span className="mt-0.5 block truncate text-2xs text-ink-faint">{entry.sourceLabel}</span>
    </span>
  </>;
  const className = 'group flex min-w-0 grow items-start gap-3 text-left';
  if (entry.source === 'brain' && entry.item.nodeId) {
    const nodeId = entry.item.nodeId;
    return <button type="button" onClick={() => { openNode(nodeId); }} className={className}>{content}</button>;
  }
  if (entry.source === 'native' && linkedNode) {
    return <button type="button" onClick={() => { openNode(linkedNode.id); }} className={className}>{content}</button>;
  }
  if (entry.source === 'native' && entry.event.externalUrl) {
    return <a href={entry.event.externalUrl} target="_blank" rel="noreferrer" className={className}>{content}<ArrowUpRight size={13} className="mt-1 shrink-0 text-ink-faint group-hover:text-accent" aria-hidden /></a>;
  }
  return <div className={className}>{content}</div>;
}
