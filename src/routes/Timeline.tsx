import { useMemo, useState } from 'react';
import { format, isToday, isYesterday, parseISO } from 'date-fns';

import { useEvents, useNodes } from '@/core/data/queries';
import { TimelineIcon } from '@/components/icons/NavIcons';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { AreaDot, ToggleChip } from '@/components/ui/Chip';
import { Button } from '@/components/ui/Button';
import { EventAnalytics, EventRangePicker } from '@/features/review/EventAnalytics';
import { eventWindowStart, groupByDay, HEALTH_KINDS, type EventWindow } from '@/core/domain/events';
import { AREA_LABEL } from '@/core/domain/areas';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import { EVENT_LABELS, type BrainEvent } from '@/types/event';
import { AREA_IDS, type AreaId } from '@/types/node';

/**
 * Everything that happened, newest first (memory/reports/delivery-history.md Phase 6).
 *
 * Days with nothing in them are not rendered. A timeline that lists every empty
 * date is mostly scrolling, and the gaps are legible from the dates themselves.
 */
export default function Timeline() {
  const [range, setRange] = useState<EventWindow>(90);
  const since = eventWindowStart(range);
  const events = useEvents(since === undefined ? {} : { since });
  const nodes = useNodes();
  const [areas, setAreas] = useState<AreaId[]>([]);

  const titleOf = useMemo(() => {
    const map = new Map(nodes.data.map((n) => [n.id, n.title]));
    return (id: string | undefined) => (id ? map.get(id) : undefined);
  }, [nodes.data]);

  const filtered = useMemo(
    () =>
      areas.length === 0
        ? events.data
        : events.data.filter((e) => e.areas.some((a) => areas.includes(a))),
    [events.data, areas],
  );

  const days = useMemo(() => groupByDay(filtered), [filtered]);

  const presentAreas = useMemo(() => {
    const set = new Set<AreaId>();
    for (const e of events.data) for (const a of e.areas) set.add(a);
    return AREA_IDS.filter((a) => set.has(a));
  }, [events.data]);

  if (events.error) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={events.error.message} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[72ch] px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-4 mb-9 animate-rise">
        <div className="flex items-end justify-between gap-6 flex-wrap">
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-2xl leading-none">Timeline</h1>
            <p className="text-sm text-ink-lo prose-col">
              {range === 90 ? 'The last 90 days' : range === 365 ? 'The last year' : 'All time'}, as they happened.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <p className="text-xs text-ink-faint tnum">{filtered.length}</p>
            <EventRangePicker range={range} onChange={setRange} />
          </div>
        </div>

        {presentAreas.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {presentAreas.map((a) => (
              <ToggleChip
                key={a}
                on={areas.includes(a)}
                dot={a}
                onClick={() => {
                  setAreas((cur) => (cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a]));
                }}
              >
                {AREA_LABEL[a]}
              </ToggleChip>
            ))}
          </div>
        )}
      </header>

      {events.hydrated && (
        <div className="mb-10">
          <EventAnalytics events={filtered} range={range} />
        </div>
      )}

      {!events.hydrated ? (
        <SkeletonRows rows={8} />
      ) : days.length === 0 ? (
        <Empty
          icon={<TimelineIcon />}
          title={
            areas.length > 0 ? 'Nothing in those areas yet.' : 'Nothing logged yet.'
          }
          action={<p className="max-w-[42ch] text-xs text-ink-lo">Tick a habit or finish a task, and it lands here.</p>}
        />
      ) : (
        <TimelineDays key={range} days={days} titleOf={titleOf} />
      )}
    </div>
  );
}

function TimelineDays({
  days,
  titleOf,
}: {
  days: ReturnType<typeof groupByDay>;
  titleOf: (id: string | undefined) => string | undefined;
}) {
  const [limit, setLimit] = useState(60);
  return (
    <div className="flex flex-col gap-8">
      {days.slice(0, limit).map((day) => (
        <section key={day.date} className="flex flex-col gap-2">
          <h2 className="flex items-baseline gap-3 border-b border-hair pb-2">
            <span className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
              {dayLabel(day.date)}
            </span>
            <span className="text-2xs text-ink-faint">
              {format(parseISO(day.date), 'd MMM')}
            </span>
            <span className="tnum font-mono text-2xs text-ink-faint ml-auto">
              {day.events.length}
            </span>
          </h2>
          <ul className="flex flex-col">
            {day.events.map((event) => (
              <EventRow key={event.id} event={event} title={titleOf(event.nodeId)} />
            ))}
          </ul>
        </section>
      ))}
      {days.length > limit && (
        <Button variant="ghost" size="sm" className="self-center" onClick={() => { setLimit((current) => current + 60); }}>
          Show older days
          <span className="tnum text-ink-faint">{days.length - limit}</span>
        </Button>
      )}
    </div>
  );
}

function dayLabel(date: string): string {
  const d = parseISO(date);
  if (isToday(d)) return 'Today';
  if (isYesterday(d)) return 'Yesterday';
  return format(d, 'EEEE');
}

function EventRow({ event, title }: { event: BrainEvent; title: string | undefined }) {
  const detail = describe(event);
  return (
    <li className="border-b border-hair last:border-0">
      <div className="flex items-center gap-3 min-h-8 py-1">
        {event.areas[0] && <AreaDot area={event.areas[0]} size={5} />}
        <span className="w-[9ch] shrink-0 text-2xs uppercase tracking-[0.1em] text-ink-faint">
          {EVENT_LABELS[event.kind]}
        </span>
        {title ? (
          <button
            type="button"
            onClick={() => { openNode(event.nodeId ?? ''); }}
            className="truncate text-sm text-ink-hi grow text-left hover:text-accent transition-colors duration-(--duration-micro)"
          >
            {title}
          </button>
        ) : (
          <span className={cx('truncate text-sm grow', detail ? 'text-ink-hi' : 'text-ink-faint')}>
            {event.note ?? '—'}
          </span>
        )}
        {detail && <span className="shrink-0 tnum text-xs text-ink-lo">{detail}</span>}
      </div>
    </li>
  );
}

/** The value, in the units that kind is read in. */
function describe(event: BrainEvent): string | null {
  if (event.value === undefined) return null;
  const health = HEALTH_KINDS.find((h) => h.kind === event.kind);
  if (health) return health.format(event.value);
  if (event.kind === 'habit_tick') return null;
  return event.unit ? `${String(event.value)}${event.unit}` : String(event.value);
}
