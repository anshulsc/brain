import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Flame } from 'lucide-react';

import { useEvents, useNodes } from '@/core/data/queries';
import { useDeleteEvent, useLogEvent } from '@/core/data/mutations';
import { toastError } from '@/core/state/toast';
import { ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { AreaDot, ToggleChip } from '@/components/ui/Chip';
import { AreaBar } from '@/components/ui/AreaBar';
import { duration } from '@/core/state/session';
import { Button, IconButton } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Field';
import { NodeRow } from '@/features/nodes/NodeRow';
import { EventAnalytics, EventRangePicker } from '@/features/review/EventAnalytics';
import { eventWindowStart, type EventWindow } from '@/core/domain/events';
import {
  monthOf,
  periodDate,
  reflectionId,
  reviewPeriod,
  shiftPeriod,
  weekOf,
  type Period,
  type Scale,
  type Stat,
  type Trace,
} from '@/core/domain/review';
import type { BrainEvent } from '@/types/event';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';

/**
 * The weekly review (memory/reports/delivery-history.md Phase 7).
 *
 * Its gate is that the owner reads it and learns something he did not already
 * know, which rules out a page of totals he could have counted himself. So the
 * two things it leads with are the two he cannot see from any other screen:
 * what has stalled, and how the week actually went against how it was meant to.
 *
 * Every number opens to the rows behind it — a stat you cannot check is a stat
 * you cannot act on.
 */
export default function Review() {
  const nodes = useNodes();
  const [range, setRange] = useState<EventWindow>(90);
  const since = eventWindowStart(range);
  const events = useEvents(since === undefined ? {} : { since });
  const [scale, setScale] = useState<Scale>('week');
  const [offset, setOffset] = useState(0);

  const period = useMemo(
    () => shiftPeriod(scale === 'week' ? weekOf(new Date()) : monthOf(new Date()), offset),
    [scale, offset],
  );
  const review = useMemo(
    () => reviewPeriod(period, nodes.data, events.data),
    [period, nodes.data, events.data],
  );

  const dataError = nodes.error ?? events.error;
  if (dataError) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={dataError.message} />
      </div>
    );
  }

  const noun = scale === 'week' ? 'week' : 'month';

  return (
    <div className="mx-auto max-w-[76ch] px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-3 mb-10 animate-rise">
        <div className="flex items-center gap-2 flex-wrap">
          <IconButton label={`Previous ${noun}`} size="sm" onClick={() => { setOffset(offset - 1); }}>
            <ChevronLeft size={14} strokeWidth={1.5} />
          </IconButton>
          <p className="text-2xs uppercase tracking-[0.14em] text-ink-lo">{period.label}</p>
          <IconButton
            label={`Next ${noun}`}
            size="sm"
            disabled={offset >= 0}
            onClick={() => { setOffset(offset + 1); }}
          >
            <ChevronRight size={14} strokeWidth={1.5} />
          </IconButton>

          {/* Switching scale returns to the current period. Carrying "8 weeks
              ago" over to "8 months ago" is never what anybody meant. */}
          <span className="flex items-center gap-1.5 ml-auto">
            {(['week', 'month'] as const).map((s) => (
              <ToggleChip
                key={s}
                on={scale === s}
                onClick={() => { setScale(s); setOffset(0); }}
              >
                {s === 'week' ? 'Week' : 'Month'}
              </ToggleChip>
            ))}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-2xs uppercase tracking-[0.1em] text-ink-faint">History</span>
          <EventRangePicker range={range} onChange={setRange} />
        </div>
        <h1 className="font-display text-2xl leading-none">
          {offset === 0
            ? `This ${noun}`
            : offset === -1
              ? `Last ${noun}`
              : `That ${noun}`}
        </h1>
        <p className="text-sm text-ink-lo prose-col">
          {review.quiet
            ? 'Nothing was logged, finished or edited. That is a finding, not an error.'
            : sentence(review.shipped.length, review.created.length, review.stalled.length)}
        </p>
        {review.bulkImport && (
          <p className="text-2xs text-ink-faint prose-col">
            Most of the database was created in this {noun}, so &ldquo;new&rdquo; here means
            imported, not started. The counts below are honest; the achievement they imply is not.
          </p>
        )}
      </header>

      {!nodes.hydrated || !events.hydrated ? (
        <SkeletonRows rows={10} />
      ) : (
        <div className="flex flex-col gap-12">
          {review.stalled.length > 0 && (
            <Section title="Stalled" note="Active, but untouched for three weeks or more.">
              <ul className="flex flex-col">
                {review.stalled.slice(0, 8).map(({ node, days }) => (
                  <li key={node.id} className="border-b border-hair last:border-0">
                    <button
                      type="button"
                      onClick={() => { openNode(node.id); }}
                      className="w-full flex items-center gap-3 min-h-8 py-1 text-left hover:bg-raised px-2 -mx-2 rounded-xs transition-colors duration-(--duration-micro)"
                    >
                      {node.areas[0] && <AreaDot area={node.areas[0]} size={5} />}
                      <span className="truncate text-sm text-ink-hi grow">{node.title}</span>
                      <span className="shrink-0 tnum text-2xs text-negative">
                        {days} days quiet
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title="Habits">
            <StatLine stat={review.habits} />
            {review.perHabit.length > 0 && (
              <ul className="flex flex-col gap-1.5 mt-3">
                {review.perHabit.map(({ habit, done, due }) => (
                  <li key={habit.id} className="flex items-center gap-3">
                    <span className="flex items-center gap-2 w-[22ch] shrink-0 min-w-0">
                      {habit.areas[0] && <AreaDot area={habit.areas[0]} size={5} />}
                      <button
                        type="button"
                        onClick={() => { openNode(habit.id); }}
                        className="truncate text-xs text-ink-lo hover:text-accent transition-colors duration-(--duration-micro)"
                      >
                        {habit.title}
                      </button>
                    </span>
                    <span className="flex items-center gap-1 grow">
                      {Array.from({ length: due }, (_, i) => (
                        <span
                          key={i}
                          aria-hidden
                          className={cx('block h-1.5 w-4 rounded-xs', i < done ? 'bg-accent/70' : 'bg-inset')}
                        />
                      ))}
                    </span>
                    <span className="shrink-0 tnum font-mono text-2xs text-ink-faint">
                      {done}/{due}
                      {done === due && due >= 5 && (
                        <Flame size={10} strokeWidth={1.5} className="inline ml-1 text-accent" aria-label="all of them" />
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {review.tallies.length > 0 && (
            <Section title="The month's count" note="Reached a finished status this month.">
              <div className="grid gap-4 grid-cols-2 sm:grid-cols-4">
                {review.tallies.map((stat) => (
                  <StatLine key={stat.label} stat={stat} />
                ))}
              </div>
            </Section>
          )}

          <Section title="Body">
            <div className="grid gap-4 sm:grid-cols-2">
              {review.body.map((stat) => (
                <StatLine key={stat.label} stat={stat} />
              ))}
            </div>
          </Section>

          {review.shipped.length > 0 && (
            <Section title="Finished" note={`${String(review.shipped.length)} this week.`}>
              <ul className="flex flex-col">
                {review.shipped.map((n) => (
                  <NodeRow key={n.id} node={n} />
                ))}
              </ul>
            </Section>
          )}

          {review.created.length > 0 && (
            <Section
              title="New"
              note={
                review.bulkImport
                  ? `${String(review.created.length)} added — mostly the import.`
                  : `${String(review.created.length)} added.`
              }
            >
              <ul className="flex flex-col">
                {review.created.slice(0, 10).map((n) => (
                  <NodeRow key={n.id} node={n} />
                ))}
              </ul>
            </Section>
          )}

          {review.hoursByArea.length > 0 && (
            <Section title="Where the time went" note="Timed sessions, by area.">
              <ul className="flex flex-col gap-1">
                {review.hoursByArea.map(({ area, minutes, inputs }) => (
                  <AreaBar
                    key={area}
                    area={area}
                    count={minutes}
                    max={review.hoursByArea[0]?.minutes ?? 1}
                    format={duration}
                    detail={inputs.map((i) => i.title).join('\n')}
                  />
                ))}
              </ul>
            </Section>
          )}

          {review.byArea.length > 0 && (
            <Section title="Where the attention went" note="Nodes finished, started or edited, by area.">
              <ul className="flex flex-col gap-2.5">
                {review.byArea.map(({ area, count, inputs }) => (
                  <AreaBar
                    key={area}
                    area={area}
                    count={count}
                    max={review.byArea[0]?.count ?? 1}
                    detail={inputs.map((i) => i.title).join('\n')}
                  />
                ))}
              </ul>
            </Section>
          )}

          <EventAnalytics events={events.data} range={range} />

          {/* Last, because it is written after the numbers are read. Keyed by
              period so moving between them loads that note, not this one's. */}
          <Reflection key={period.key} period={period} existing={review.reflection} />
        </div>
      )}
    </div>
  );
}

/**
 * The one thing in the review that is written rather than computed.
 *
 * A review with no conclusion evaporates: you notice the same stall three weeks
 * running and never write down why. This is a plain note, one per period, id
 * `reflection_{key}` so re-saving overwrites and clearing deletes.
 */
function Reflection({ period, existing }: { period: Period; existing: BrainEvent | null }) {
  const [text, setText] = useState(existing?.note ?? '');
  const log = useLogEvent();
  const remove = useDeleteEvent();

  const saved = existing?.note ?? '';
  const dirty = text.trim() !== saved;
  const id = reflectionId(period);

  const commit = () => {
    const next = text.trim();
    if (next === saved) return;
    if (next === '') {
      remove.mutate(id, { onError: () => { toastError('Could not clear the note'); } });
      return;
    }
    log.mutate(
      { id, kind: 'reflection', date: periodDate(period), areas: [], note: next },
      { onError: () => { toastError('Could not save the note'); } },
    );
  };

  return (
    <Section title="What I make of it" note={saved && !dirty ? 'Saved.' : undefined}>
      <Textarea
        value={text}
        placeholder="One honest sentence beats a paragraph of summary."
        aria-label={`Reflection for ${period.label}`}
        onChange={(e) => { setText(e.target.value); }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            commit();
          }
        }}
      />
      {dirty && (
        <div className="flex items-center gap-2 self-end">
          <span className="text-2xs text-ink-faint">Unsaved</span>
          <Button size="sm" onClick={commit}>
            Save
          </Button>
        </div>
      )}
    </Section>
  );
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">{title}</h2>
        {note && <span className="text-2xs text-ink-faint">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** A number, what it is made of, and — when it is withheld — why. */
function StatLine({ stat }: { stat: Stat }) {
  const [open, setOpen] = useState(false);
  const traceable = stat.inputs.length > 0;

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        disabled={!traceable}
        onClick={() => { setOpen(!open); }}
        aria-expanded={traceable ? open : undefined}
        className="flex items-baseline gap-3 text-left disabled:cursor-default"
      >
        <span className="text-2xs uppercase tracking-[0.1em] text-ink-faint w-[10ch] shrink-0">
          {stat.label}
        </span>
        <span className={cx('tnum text-md', stat.value === null ? 'text-ink-faint' : 'text-ink-hi')}>
          {stat.value ?? '—'}
        </span>
        {stat.detail && <span className="text-2xs text-ink-lo">{stat.detail}</span>}
      </button>

      {stat.basis && <p className="text-2xs text-ink-faint pl-[calc(10ch+0.75rem)]">{stat.basis}</p>}

      {open && traceable && (
        <ul className="flex flex-col gap-0.5 pl-[calc(10ch+0.75rem)] pt-1">
          {stat.inputs.map((input: Trace) => (
            <li key={input.id} className="text-2xs text-ink-lo tnum">
              {input.title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function sentence(shipped: number, created: number, stalled: number): string {
  const parts: string[] = [];
  parts.push(shipped === 1 ? 'One thing finished' : `${String(shipped)} things finished`);
  if (created > 0) parts.push(created === 1 ? 'one new' : `${String(created)} new`);
  if (stalled > 0) {
    parts.push(stalled === 1 ? 'one thing has stalled' : `${String(stalled)} things have stalled`);
  }
  return `${parts.join(', ')}.`;
}
