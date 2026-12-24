import { useMemo, useState } from 'react';
import { GraduationCap } from 'lucide-react';

import { useEdges, useNodes } from '@/core/data/queries';
import { Button } from '@/components/ui/Button';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { StatusPill } from '@/components/ui/Chip';
import { LinkGlyph } from '@/features/links/LinkBadge';
import { Cell, Deadline, FocusHeader, ReadyBar, SortBar } from '@/features/focus/parts';
import { daysUntil } from '@/core/utils/dates';
import { openNewNode, openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

/**
 * The application board. An application is a deadline with paperwork attached,
 * so the deadline sorts and the paperwork is four bars rather than four
 * columns of the word "done".
 *
 * The required-documents count comes from the `requires` edges the migration
 * inferred (memory/reports/gap-analysis.md — 35 of the 45 edges are exactly this), which
 * is what makes the graph load-bearing rather than decorative here.
 */
type Sort = 'deadline' | 'readiness' | 'university';

const SORTS = [
  { id: 'deadline', label: 'Deadline' },
  { id: 'readiness', label: 'Readiness' },
  { id: 'university', label: 'University' },
] as const satisfies readonly { id: Sort; label: string }[];

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * A document status counts as ready when it says so. The workbook wrote these
 * as "✅ Done", "🟡 In Progress", "2/3 Received", "Pending" — so the emoji is
 * stripped before matching, and a partial count like "2/3 Received" correctly
 * fails to match, because two of three letters is not ready.
 */
const READY = /^(done|ready|submitted|received|final|complete[d]?|yes)$/i;
const isReady = (v: unknown): boolean =>
  typeof v === 'string' ? READY.test(v.replace(/^[^\p{L}\p{N}]+/u, '').trim()) : v === true;

function paperwork(node: BrainNode) {
  return [
    { label: 'SOP', done: isReady(node.fields.sopStatus) },
    { label: 'CV', done: isReady(node.fields.cvStatus) },
    { label: 'Letters', done: isReady(node.fields.lorStatus) },
    { label: 'Transcripts', done: isReady(node.fields.transcriptStatus) },
    { label: 'Fee', done: node.fields.feePaid === true },
  ];
}

const readiness = (node: BrainNode): number =>
  paperwork(node).filter((s) => s.done).length / paperwork(node).length;

export default function Applications() {
  const nodes = useNodes({ type: 'application' });
  const edges = useEdges();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('deadline');

  /** How many `requires` edges each application carries — its document list. */
  const requiredCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of edges.data) {
      if (e.rel === 'requires') counts.set(e.from, (counts.get(e.from) ?? 0) + 1);
    }
    return counts;
  }, [edges.data]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = nodes.data.filter((n) => {
      if (!needle) return true;
      return [n.title, str(n.fields.university) ?? '', str(n.fields.program) ?? '', n.tags.join(' ')]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });

    return [...list].sort((a, b) => {
      if (sort === 'university') {
        return (str(a.fields.university) ?? a.title).localeCompare(
          str(b.fields.university) ?? b.title,
        );
      }
      if (sort === 'readiness') return readiness(b) - readiness(a);
      const da = daysUntil(str(a.fields.deadline)) ?? Number.MAX_SAFE_INTEGER;
      const db = daysUntil(str(b.fields.deadline)) ?? Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  }, [nodes.data, q, sort]);

  const submitted = filtered.filter((n) => n.status === 'submitted' || n.status === 'decided');
  const live = filtered.filter((n) => !submitted.includes(n));

  if (nodes.error) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10">
        <ErrorState message={nodes.error.message} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10 md:py-14">
      <FocusHeader
        title="Applications"
        lede="Every deadline, and how much of the paperwork is actually finished."
        count={filtered.length}
        total={nodes.data.length}
        query={q}
        onQuery={setQ}
      >
        <SortBar options={SORTS} value={sort} onChange={setSort} />
      </FocusHeader>

      {!nodes.hydrated ? (
        <SkeletonRows rows={6} />
      ) : filtered.length === 0 ? (
        <Empty
          icon={<GraduationCap strokeWidth={1.5} />}
          title={q ? 'Nothing matches that.' : 'No applications yet.'}
          action={<Button size="sm" onClick={() => { openNewNode('application'); }}>Add an application</Button>}
        />
      ) : (
        <div className="flex flex-col gap-10">
          <Group title="In flight" list={live} requiredCount={requiredCount} />
          <Group title="Sent" list={submitted} requiredCount={requiredCount} />
        </div>
      )}
    </div>
  );
}

function Group({
  title,
  list,
  requiredCount,
}: {
  title: string;
  list: BrainNode[];
  requiredCount: Map<string, number>;
}) {
  if (list.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline gap-3 border-b border-hair pb-2">
        <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">{title}</h2>
        <span className="tnum font-mono text-2xs text-ink-faint">{list.length}</span>
      </div>
      <ul className="flex flex-col">
        {list.map((n) => (
          <ApplicationRow key={n.id} node={n} requires={requiredCount.get(n.id) ?? 0} />
        ))}
      </ul>
    </section>
  );
}

function ApplicationRow({ node, requires }: { node: BrainNode; requires: number }) {
  const university = str(node.fields.university) ?? node.title;
  const program = str(node.fields.program);
  const outcome = str(node.fields.outcome);

  return (
    <li className="border-b border-hair last:border-0">
      <button
        type="button"
        onClick={() => { openNode(node.id); }}
        className="group w-full flex items-center gap-3 min-h-9 py-1 px-2 -mx-2 rounded-xs text-left hover:bg-raised transition-colors duration-(--duration-micro)"
      >
        <span className="truncate text-sm text-ink-hi w-[22ch] shrink-0">{university}</span>
        <Cell className="w-[20ch] shrink-0 hidden sm:block">{program ?? '—'}</Cell>

        <span className="shrink-0 hidden md:block">
          <ReadyBar steps={paperwork(node)} />
        </span>

        {requires > 0 && (
          <span
            className="shrink-0 tnum font-mono text-2xs text-ink-faint hidden lg:block"
            title={`${String(requires)} documents linked to this application`}
          >
            {requires} docs
          </span>
        )}

        <span className="grow" />

        <LinkGlyph url={str(node.fields.portalUrl) ?? node.url} />

        {outcome && outcome !== 'pending' && (
          <span
            className={cx(
              'shrink-0 text-2xs',
              outcome === 'offer' ? 'text-positive' : outcome === 'reject' ? 'text-negative' : 'text-ink-lo',
            )}
          >
            {outcome}
          </span>
        )}

        {node.status && (
          <span className="shrink-0 hidden sm:block">
            <StatusPill status={node.status} />
          </span>
        )}

        <span className="shrink-0 w-[10ch] text-right">
          <Deadline iso={node.fields.deadline} />
        </span>
      </button>
    </li>
  );
}
