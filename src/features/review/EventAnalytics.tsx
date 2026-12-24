import { useMemo } from 'react';
import { eachDayOfInterval, format, parseISO } from 'date-fns';

import { AreaDot, ToggleChip } from '@/components/ui/Chip';
import { AREA_COLOR, AREA_LABEL } from '@/core/domain/areas';
import { lastDays, today, type EventWindow } from '@/core/domain/events';
import { AREA_IDS, type AreaId } from '@/types/node';
import type { BrainEvent } from '@/types/event';

const HEAT_LEVELS = [0, 18, 38, 62, 86] as const;

export function EventRangePicker({
  range,
  onChange,
}: {
  range: EventWindow;
  onChange: (range: EventWindow) => void;
}) {
  return (
    <div className="flex items-center gap-1.5" aria-label="Event history range">
      {([90, 365, 'all'] as const).map((option) => (
        <ToggleChip key={option} on={range === option} onClick={() => { onChange(option); }}>
          {option === 90 ? '90d' : option === 365 ? '1 Year' : 'All Time'}
        </ToggleChip>
      ))}
    </div>
  );
}

export function EventAnalytics({
  events,
  range,
}: {
  events: readonly BrainEvent[];
  range: EventWindow;
}) {
  const days = useMemo(() => datesForRange(events, range), [events, range]);
  const counts = useMemo(() => countByDay(events), [events]);
  const heatmaps = useMemo(() => {
    if (range !== 'all') {
      return [{
        key: range === 90 ? 'quarter' : 'year',
        title: range === 90 ? 'Quarterly activity' : 'Yearly activity',
        days,
      }];
    }
    const byYear = new Map<string, string[]>();
    for (const date of days) {
      const year = date.slice(0, 4);
      byYear.set(year, [...(byYear.get(year) ?? []), date]);
    }
    return [...byYear.entries()].reverse().map(([year, dates]) => ({
      key: year,
      title: `${year} activity`,
      days: dates,
    }));
  }, [days, range]);

  return (
    <section className="flex flex-col gap-8" aria-label="Extended event analytics">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Activity over time</h2>
        <span className="text-2xs text-ink-faint">{events.length} events</span>
      </div>

      {heatmaps.map((heatmap) => (
        <ActivityHeatmap
          key={heatmap.key}
          title={heatmap.title}
          days={heatmap.days}
          counts={counts}
        />
      ))}
      <AreaAttentionTrend events={events} days={days} />
    </section>
  );
}

function ActivityHeatmap({
  title,
  days,
  counts,
}: {
  title: string;
  days: readonly string[];
  counts: ReadonlyMap<string, number>;
}) {
  const first = days[0];
  const padding = first ? (parseISO(first).getDay() + 6) % 7 : 0;
  const cells: (string | null)[] = [...Array.from({ length: padding }, () => null), ...days];
  const maximum = Math.max(1, ...counts.values());

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <h3 className="text-xs text-ink-lo">{title}</h3>
        <div className="flex items-center gap-1 text-2xs text-ink-faint" aria-hidden>
          Less
          {HEAT_LEVELS.map((level) => (
            <span key={level} className="size-2 rounded-[2px]" style={{ background: heatColor(level) }} />
          ))}
          More
        </div>
      </div>
      <div className="overflow-x-auto pb-2">
        <div
          className="grid w-max grid-flow-col gap-[3px]"
          style={{ gridTemplateRows: 'repeat(7, 10px)' }}
          role="img"
          aria-label={`${title}. ${String(counts.size)} active days.`}
        >
          {cells.map((date, index) => {
            if (!date) return <span key={`pad-${String(index)}`} className="size-2.5" aria-hidden />;
            const count = counts.get(date) ?? 0;
            const level = count === 0 ? 0 : Math.max(1, Math.ceil((count / maximum) * 4));
            return (
              <span
                key={date}
                title={`${format(parseISO(date), 'd MMM yyyy')} — ${String(count)} ${count === 1 ? 'event' : 'events'}`}
                className="size-2.5 rounded-[2px]"
                style={{ background: heatColor(level) }}
                aria-hidden
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

function AreaAttentionTrend({
  events,
  days,
}: {
  events: readonly BrainEvent[];
  days: readonly string[];
}) {
  const months = useMemo(
    () => [...new Set(days.map((date) => date.slice(0, 7)))],
    [days],
  );
  const monthIndex = useMemo(() => new Map(months.map((month, index) => [month, index])), [months]);
  const totals = useMemo(() => {
    const result = new Map<AreaId, number[]>();
    for (const area of AREA_IDS) result.set(area, Array.from({ length: months.length }, () => 0));
    for (const event of events) {
      const index = monthIndex.get(event.date.slice(0, 7));
      if (index === undefined) continue;
      for (const area of event.areas) {
        const series = result.get(area);
        if (series) series[index] = (series[index] ?? 0) + 1;
      }
    }
    return result;
  }, [events, monthIndex, months.length]);
  const areas = AREA_IDS.filter((area) => (totals.get(area) ?? []).some((count) => count > 0));
  const maxTotal = Math.max(
    1,
    ...months.map((_, index) => areas.reduce((sum, area) => sum + (totals.get(area)?.[index] ?? 0), 0)),
  );

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-xs text-ink-lo">Area attention</h3>
        <span className="text-2xs text-ink-faint">Logged events by month</span>
      </div>
      {areas.length === 0 || months.length === 0 ? (
        <p className="py-5 text-sm text-ink-faint">No area-attributed activity in this window.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <svg
              viewBox="0 0 720 190"
              className="h-auto w-full min-w-[30rem]"
              role="img"
              aria-label={`Stacked monthly event totals across ${String(areas.length)} life areas.`}
            >
              <AreaPaths months={months} totals={totals} areas={areas} maximum={maxTotal} />
              <line x1="34" x2="712" y1="150" y2="150" stroke="var(--color-hair)" />
              <text x="4" y="153" fill="var(--color-ink-faint)" fontSize="10">0</text>
              <text x="4" y="28" fill="var(--color-ink-faint)" fontSize="10">{maxTotal}</text>
              {months.map((month, index) => {
                const step = Math.max(1, Math.ceil(months.length / 6));
                if (index % step !== 0 && index !== months.length - 1) return null;
                const x = monthX(index, months.length);
                return (
                  <text key={month} x={x} y="172" fill="var(--color-ink-faint)" fontSize="10" textAnchor="middle">
                    {format(parseISO(`${month}-01`), months.length > 12 ? 'MMM yy' : 'MMM')}
                  </text>
                );
              })}
            </svg>
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-2">
            {areas.map((area) => {
              const total = (totals.get(area) ?? []).reduce((sum, count) => sum + count, 0);
              return (
                <li key={area} className="flex items-center gap-1.5 text-2xs text-ink-lo">
                  <AreaDot area={area} size={5} />
                  {AREA_LABEL[area]}
                  <span className="tnum text-ink-faint">{total}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function AreaPaths({
  months,
  totals,
  areas,
  maximum,
}: {
  months: readonly string[];
  totals: ReadonlyMap<AreaId, number[]>;
  areas: readonly AreaId[];
  maximum: number;
}) {
  const baseline = Array.from({ length: months.length }, () => 0);
  return areas.map((area) => {
    const values = totals.get(area) ?? [];
    const lower = [...baseline];
    const upper = baseline.map((base, index) => base + (values[index] ?? 0));
    for (let index = 0; index < baseline.length; index += 1) baseline[index] = upper[index] ?? 0;
    const top = upper.map((value, index) => `${String(monthX(index, months.length))},${String(monthY(value, maximum))}`);
    const bottom = lower
      .map((value, index) => `${String(monthX(index, months.length))},${String(monthY(value, maximum))}`)
      .reverse();
    return (
      <path
        key={area}
        d={`M ${top.join(' L ')} L ${bottom.join(' L ')} Z`}
        fill={AREA_COLOR[area]}
        fillOpacity="0.68"
        stroke={AREA_COLOR[area]}
        strokeWidth="1"
      />
    );
  });
}

function datesForRange(events: readonly BrainEvent[], range: EventWindow): string[] {
  if (range !== 'all') return lastDays(range);
  const end = parseISO(today());
  const earliest = events.reduce((minimum, event) => event.date < minimum ? event.date : minimum, today());
  const fallbackDays = lastDays(365);
  const start = events.length === 0
    ? parseISO(fallbackDays[0] ?? today())
    : parseISO(earliest);
  return start > end ? [] : eachDayOfInterval({ start, end }).map((date) => format(date, 'yyyy-MM-dd'));
}

function countByDay(events: readonly BrainEvent[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const event of events) counts.set(event.date, (counts.get(event.date) ?? 0) + 1);
  return counts;
}

function heatColor(level: number): string {
  const index = Math.max(0, Math.min(HEAT_LEVELS.length - 1, Math.round(level)));
  const intensity = HEAT_LEVELS[index] ?? 0;
  return intensity === 0
    ? 'var(--color-inset)'
    : `color-mix(in srgb, var(--color-accent) ${String(intensity)}%, var(--color-inset))`;
}

function monthX(index: number, count: number): number {
  return 38 + (index * 668) / Math.max(1, count - 1);
}

function monthY(value: number, maximum: number): number {
  return 150 - (value / maximum) * 126;
}
