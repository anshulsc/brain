import { useMemo, useState } from 'react';
import { Mail, Users } from 'lucide-react';

import { useNodes } from '@/core/data/queries';
import { Button } from '@/components/ui/Button';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { LinkGlyph } from '@/features/links/LinkBadge';
import { Cell, Deadline, FocusHeader, SortBar } from '@/features/focus/parts';
import { daysUntil } from '@/core/utils/dates';
import { openNewNode, openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

/**
 * The professor directory. Seven rows in the workbook, and the only questions
 * ever asked of them were: who have I not written to, who has not replied, and
 * whose deadline is closest. So those are the groups, and everything else is a
 * column.
 *
 * `fields` on a `person` is loosely typed by design (the schema is a
 * `looseObject`), so each read is narrowed here rather than trusted.
 */
type Sort = 'deadline' | 'fit' | 'name' | 'institution';

const SORTS = [
  { id: 'deadline', label: 'Deadline' },
  { id: 'fit', label: 'Fit' },
  { id: 'name', label: 'Name' },
  { id: 'institution', label: 'Institution' },
] as const satisfies readonly { id: Sort; label: string }[];

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const bool = (v: unknown): boolean => v === true;

/** Not written to → written to, no reply → replied. The order of work. */
function stage(n: BrainNode): 0 | 1 | 2 {
  if (bool(n.fields.replied)) return 2;
  if (bool(n.fields.formSubmitted) || str(n.fields.lastContactAt)) return 1;
  return 0;
}

const STAGE_META = [
  { title: 'Not contacted', note: 'No email sent, no form submitted.' },
  { title: 'Waiting on a reply', note: 'Contacted; nothing back yet.' },
  { title: 'Replied', note: 'The conversation is open.' },
] as const;

export default function Professors() {
  const nodes = useNodes({ type: 'person' });
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('deadline');

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = nodes.data.filter((n) => {
      if (!needle) return true;
      const haystack = [
        n.title,
        n.summary ?? '',
        str(n.fields.institution) ?? '',
        str(n.fields.researchArea) ?? '',
        str(n.fields.lab) ?? '',
        n.tags.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });

    return [...list].sort((a, b) => {
      if (sort === 'name') return a.title.localeCompare(b.title);
      if (sort === 'institution') {
        return (str(a.fields.institution) ?? 'zz').localeCompare(str(b.fields.institution) ?? 'zz');
      }
      if (sort === 'fit') return (num(b.fields.fitScore) ?? 0) - (num(a.fields.fitScore) ?? 0);
      // Deadline: soonest first, undated last — an absent deadline is not urgent.
      const da = daysUntil(str(a.fields.deadline)) ?? Number.MAX_SAFE_INTEGER;
      const db = daysUntil(str(b.fields.deadline)) ?? Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  }, [nodes.data, q, sort]);

  const grouped = useMemo(() => {
    const buckets: BrainNode[][] = [[], [], []];
    for (const n of filtered) buckets[stage(n)]?.push(n);
    return buckets;
  }, [filtered]);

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
        title="Professors"
        lede="Who to write to, who owes a reply, and whose door closes first."
        count={filtered.length}
        total={nodes.data.length}
        query={q}
        onQuery={setQ}
      >
        <SortBar options={SORTS} value={sort} onChange={setSort} />
      </FocusHeader>

      {!nodes.hydrated ? (
        <SkeletonRows rows={8} />
      ) : filtered.length === 0 ? (
        <Empty
          icon={<Users strokeWidth={1.5} />}
          title={q ? 'Nobody matches that.' : 'No people yet.'}
          action={<Button size="sm" onClick={() => { openNewNode('person'); }}>Add a person</Button>}
        />
      ) : (
        <div className="flex flex-col gap-10">
          {grouped.map((list, i) => {
            const meta = STAGE_META[i];
            if (!meta || list.length === 0) return null;
            return (
              <section key={meta.title} className="flex flex-col gap-2">
                <div className="flex items-baseline gap-3 border-b border-hair pb-2">
                  <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">{meta.title}</h2>
                  <span className="tnum font-mono text-2xs text-ink-faint">{list.length}</span>
                  <span className="text-2xs text-ink-faint hidden md:block ml-auto">
                    {meta.note}
                  </span>
                </div>
                <ul className="flex flex-col">
                  {list.map((n) => (
                    <ProfessorRow key={n.id} node={n} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProfessorRow({ node }: { node: BrainNode }) {
  const fit = num(node.fields.fitScore);
  const institution = str(node.fields.institution);
  const area = str(node.fields.researchArea) ?? str(node.fields.lab);
  const next = str(node.fields.nextAction);
  const accepting = node.fields.acceptingStudents;

  return (
    <li className="border-b border-hair last:border-0">
      <button
        type="button"
        onClick={() => { openNode(node.id); }}
        className="group w-full flex items-center gap-3 min-h-9 py-1 px-2 -mx-2 rounded-xs text-left hover:bg-raised transition-colors duration-(--duration-micro)"
      >
        <span className="truncate text-sm text-ink-hi w-[18ch] shrink-0">{node.title}</span>
        <Cell className="w-[18ch] shrink-0 hidden sm:block">{institution ?? '—'}</Cell>
        <Cell className="grow hidden lg:block text-ink-faint">{next ?? area ?? ''}</Cell>

        {accepting === false && (
          <span className="shrink-0 text-2xs text-negative hidden sm:block">not taking</span>
        )}

        {fit !== undefined && (
          <span className="shrink-0 tnum font-mono text-2xs text-ink-lo" title="Fit score">
            {fit}
            <span className="text-ink-faint">/10</span>
          </span>
        )}

        <span className="shrink-0 flex items-center gap-1.5">
          <LinkGlyph url={str(node.fields.homepage) ?? node.url} />
          {str(node.fields.email) && (
            <Mail size={12} strokeWidth={1.5} className="text-ink-faint" aria-label="Has an email" />
          )}
        </span>

        <span className={cx('shrink-0 w-[10ch] text-right')}>
          <Deadline iso={node.fields.deadline} />
        </span>
      </button>
    </li>
  );
}
