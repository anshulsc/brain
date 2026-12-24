import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

import { useEdges, useEvents, useNodes } from '@/core/data/queries';
import { reviewArea, TREND_WEEKS, type AreaReview } from '@/core/domain/area';
import { eventWindowStart } from '@/core/domain/events';
import { AREA_COLOR, AREA_LABEL } from '@/core/domain/areas';
import { AREA_IDS } from '@/types/node';
import { ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { AreaDot, ToggleChip } from '@/components/ui/Chip';
import { Sparkline } from '@/components/ui/Sparkline';
import { NodeRow } from '@/features/nodes/NodeRow';
import { openNode } from '@/core/state/ui';

/**
 * One life area, in depth (memory/reports/delivery-history.md Phase 7).
 *
 * Colour carries area everywhere else in the app, which keeps raising a
 * question no screen answered: what is actually in here, is it moving, and what
 * does it touch. Those are the three sections, in that order.
 */
export default function Area() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const area = AREA_IDS.find((a) => a === id) ?? null;

  const nodes = useNodes();
  const events = useEvents({ since: eventWindowStart() });
  const edges = useEdges();

  const review = useMemo(
    () => (area ? reviewArea(area, nodes.data, events.data, edges.data) : null),
    [area, nodes.data, events.data, edges.data],
  );

  if (!area) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={`No life area called "${String(id)}".`} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[76ch] px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-3 mb-8 animate-rise">
        <span className="flex items-center gap-2">
          <AreaDot area={area} size={8} />
          <h1 className="font-display text-2xl leading-none">{AREA_LABEL[area]}</h1>
        </span>
        <p className="text-sm text-ink-lo prose-col">{review ? lede(review) : ' '}</p>
        <nav aria-label="Other areas" className="flex flex-wrap gap-1.5 pt-1">
          {AREA_IDS.map((a) => (
            <ToggleChip
              key={a}
              on={a === area}
              dot={a}
              onClick={() => { void navigate(`/area/${a}`); }}
            >
              {AREA_LABEL[a]}
            </ToggleChip>
          ))}
        </nav>
      </header>

      {!nodes.hydrated || !review ? (
        <SkeletonRows rows={8} />
      ) : (
        <div className="flex flex-col gap-12">
          <section className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
              <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Movement</h2>
              <span className="text-2xs text-ink-faint">
                Events and edits, {String(TREND_WEEKS)} weeks
              </span>
            </div>
            <Sparkline
              values={review.trend.map((b) => b.count)}
              color={AREA_COLOR[area]}
              label={`${AREA_LABEL[area]} activity over the last ${String(TREND_WEEKS)} weeks`}
              height={40}
            />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-1">
              <Tally label="Active" value={review.active.length} />
              <Tally label="Waiting" value={review.waiting.length} />
              <Tally label="Finished" value={review.done.length} />
              <Tally label="Stalled" value={review.stalled.length} tone={review.stalled.length > 0} />
            </div>
          </section>

          {review.neighbours.length > 0 && (
            <section className="flex flex-col gap-3">
              <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
                <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Touches</h2>
                <span className="text-2xs text-ink-faint">Shared nodes and links across the boundary.</span>
              </div>
              <ul className="flex flex-col">
                {review.neighbours.map((n) => (
                  <li key={n.area} className="border-b border-hair last:border-0">
                    <Link
                      to={`/area/${n.area}`}
                      className="flex items-center gap-3 min-h-8 py-1 px-2 -mx-2 rounded-xs hover:bg-raised transition-colors duration-(--duration-micro)"
                    >
                      <AreaDot area={n.area} size={5} />
                      <span className="text-sm text-ink-hi">{AREA_LABEL[n.area]}</span>
                      <span className="text-2xs text-ink-faint truncate">{n.via}</span>
                      <ArrowRight
                        size={12}
                        strokeWidth={1.5}
                        className="ml-auto shrink-0 text-ink-faint"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {review.stalled.length > 0 && (
            <section className="flex flex-col gap-3">
              <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
                <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Stalled here</h2>
              </div>
              <ul className="flex flex-col">
                {review.stalled.slice(0, 6).map(({ node, days }) => (
                  <li key={node.id} className="border-b border-hair last:border-0">
                    <button
                      type="button"
                      onClick={() => { openNode(node.id); }}
                      className="w-full flex items-center gap-3 min-h-8 py-1 px-2 -mx-2 text-left rounded-xs hover:bg-raised transition-colors duration-(--duration-micro)"
                    >
                      <span className="truncate text-sm text-ink-hi grow">{node.title}</span>
                      <span className="shrink-0 tnum text-2xs text-negative">{days} days quiet</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Contents review={review} />
        </div>
      )}
    </div>
  );
}

/** The nodes themselves, one bucket at a time — the whole area at once is a
 *  wall, and the question is almost always "what is live here". */
function Contents({ review }: { review: AreaReview }) {
  const buckets = [
    { key: 'active', label: 'Active', list: review.active },
    { key: 'waiting', label: 'Waiting', list: review.waiting },
    { key: 'done', label: 'Finished', list: review.done },
  ] as const;

  const [bucket, setBucket] = useState<(typeof buckets)[number]['key']>('active');
  const shown = buckets.find((b) => b.key === bucket)?.list ?? [];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4 border-b border-hair pb-2">
        <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">What is in here</h2>
        <span className="flex gap-1.5">
          {buckets.map((b) => (
            <ToggleChip
              key={b.key}
              on={bucket === b.key}
              count={b.list.length}
              onClick={() => { setBucket(b.key); }}
            >
              {b.label}
            </ToggleChip>
          ))}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="text-2xs text-ink-faint py-2">Nothing in this bucket.</p>
      ) : (
        <ul className="flex flex-col">
          {shown.slice(0, 50).map((n) => (
            <NodeRow key={n.id} node={n} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Tally({ label, value, tone }: { label: string; value: number; tone?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-2xs uppercase tracking-[0.1em] text-ink-faint">{label}</span>
      <span className={tone ? 'tnum text-md text-negative' : 'tnum text-md text-ink-hi'}>{value}</span>
    </div>
  );
}

function lede(review: AreaReview): string {
  if (review.nodes.length === 0) return 'Nothing lives in this area yet.';

  const size = `${String(review.nodes.length)} ${review.nodes.length === 1 ? 'node' : 'nodes'}`;
  if (review.quietFor === null) return `${size}, none of it dated.`;
  if (review.quietFor === 0) return `${size}. Something happened here today.`;
  if (review.quietFor === 1) return `${size}. Last touched yesterday.`;
  return `${size}. Last touched ${String(review.quietFor)} days ago.`;
}
