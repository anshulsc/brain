import { useMemo, useState } from 'react';
import { BookOpen } from 'lucide-react';

import { useNodes } from '@/core/data/queries';
import { Button } from '@/components/ui/Button';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { AreaDot, ToggleChip } from '@/components/ui/Chip';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { RecognisedBadge } from '@/features/links/LinkBadge';
import { Cell, FocusHeader, SortBar } from '@/features/focus/parts';
import { recogniseLink } from '@/core/domain/links';
import { AREA_COLOR } from '@/core/domain/areas';
import { openNewNode, openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode, NodeType } from '@/types/node';

/**
 * The reading queue: papers, books, and any saved link that is something to
 * read or watch rather than a tool. Four node types collapse into one list,
 * because "what should I read next" has never once been a question about
 * which collection something is in.
 *
 * Where it came from is carried by the link recogniser — arXiv, Substack,
 * YouTube — so a saved URL arrives already sorted by source.
 */
const READING_TYPES: readonly NodeType[] = ['paper', 'book', 'link', 'watch'];

/** Per-type status vocabularies, mapped onto three shelves. */
const IN_PROGRESS = new Set(['reading', 'watching', 'revisiting', 'doing']);
const DONE = new Set(['read', 'finished', 'watched', 'consumed', 'skimmed', 'abandoned', 'dropped']);

type Shelf = 'reading' | 'queue' | 'done';
const shelfOf = (n: BrainNode): Shelf => {
  if (n.status && IN_PROGRESS.has(n.status)) return 'reading';
  if (n.status && DONE.has(n.status)) return 'done';
  return 'queue';
};

const SHELVES = [
  { id: 'reading', title: 'Open right now', note: 'Started and not finished.' },
  { id: 'queue', title: 'Queued', note: 'Saved, not begun.' },
  { id: 'done', title: 'Finished', note: '' },
] as const satisfies readonly { id: Shelf; title: string; note: string }[];

type Sort = 'recent' | 'source' | 'title';
const SORTS = [
  { id: 'recent', label: 'Recent' },
  { id: 'source', label: 'Source' },
  { id: 'title', label: 'Title' },
] as const satisfies readonly { id: Sort; label: string }[];

export default function Reading() {
  const nodes = useNodes();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [source, setSource] = useState<string | null>(null);

  const pool = useMemo(
    () => nodes.data.filter((n) => READING_TYPES.includes(n.type)),
    [nodes.data],
  );

  /** Which sources are actually present — no chip for a site he has never saved. */
  const sources = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of pool) {
      const label = recogniseLink(n.url)?.source?.label;
      if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [pool]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = pool.filter((n) => {
      if (source && recogniseLink(n.url)?.source?.label !== source) return false;
      if (!needle) return true;
      const authors = Array.isArray(n.fields.authors) ? n.fields.authors.join(' ') : '';
      const author = typeof n.fields.author === 'string' ? n.fields.author : '';
      return [n.title, n.summary ?? '', authors, author, n.tags.join(' ')]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });

    return [...list].sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title);
      if (sort === 'source') {
        const sa = recogniseLink(a.url)?.source?.label ?? 'zz';
        const sb = recogniseLink(b.url)?.source?.label ?? 'zz';
        return sa.localeCompare(sb) || a.title.localeCompare(b.title);
      }
      return 0; // already updatedAt desc from the query
    });
  }, [pool, q, sort, source]);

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
        title="To read"
        lede="Papers, books, articles and everything saved from a link — one queue, whatever shelf it came from."
        count={filtered.length}
        total={pool.length}
        query={q}
        onQuery={setQ}
      >
        <SortBar options={SORTS} value={sort} onChange={setSort} />
      </FocusHeader>

      {sources.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-8">
          {sources.map(([label, count]) => (
            <ToggleChip
              key={label}
              on={source === label}
              count={count}
              onClick={() => { setSource(source === label ? null : label); }}
            >
              {label}
            </ToggleChip>
          ))}
        </div>
      )}

      {!nodes.hydrated ? (
        <SkeletonRows rows={10} />
      ) : filtered.length === 0 ? (
        <Empty
          icon={<BookOpen strokeWidth={1.5} />}
          title={q || source ? 'Nothing matches that.' : 'Nothing to read yet.'}
          action={<Button size="sm" onClick={() => { openNewNode('paper'); }}>Add something to read</Button>}
        />
      ) : (
        <div className="flex flex-col gap-10">
          {SHELVES.map((shelf) => {
            const list = filtered.filter((n) => shelfOf(n) === shelf.id);
            if (list.length === 0) return null;
            return (
              <section key={shelf.id} className="flex flex-col gap-2">
                <div className="flex items-baseline gap-3 border-b border-hair pb-2">
                  <h2 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">{shelf.title}</h2>
                  <span className="tnum font-mono text-2xs text-ink-faint">{list.length}</span>
                  {shelf.note && (
                    <span className="text-2xs text-ink-faint hidden md:block ml-auto">
                      {shelf.note}
                    </span>
                  )}
                </div>
                <ul className={cx('flex flex-col', shelf.id === 'done' && 'opacity-60')}>
                  {list.map((n) => (
                    <ReadingRow key={n.id} node={n} />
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

function ReadingRow({ node }: { node: BrainNode }) {
  const link = recogniseLink(node.url);
  const byline = authorLine(node);
  const primaryArea = node.areas[0];

  return (
    <li className="border-b border-hair last:border-0">
      <div
        className={cx(
          'group flex items-center gap-3 min-h-9 py-1 px-2.5 -mx-2 rounded-xs',
          'hover:bg-raised transition-all duration-(--duration-micro)',
          'border-l-2',
        )}
        style={{
          borderLeftColor: primaryArea ? AREA_COLOR[primaryArea] : 'var(--color-hair)',
        }}
      >
        <TypeBadge type={node.type} size="xs" />
        {node.areas.length > 1 && (
          <span className="flex items-center gap-1 shrink-0">
            {node.areas.slice(1, 3).map((a) => (
              <AreaDot key={a} area={a} size={4} />
            ))}
          </span>
        )}

        <button
          type="button"
          onClick={() => { openNode(node.id); }}
          className="truncate text-sm text-ink-hi grow min-w-0 text-left hover:text-accent transition-colors duration-(--duration-micro)"
        >
          {node.title}
        </button>

        {byline && <Cell className="w-[20ch] shrink-0 hidden lg:block">{byline}</Cell>}

        {typeof node.fields.year === 'number' && (
          <span className="shrink-0 tnum font-mono text-2xs text-ink-faint hidden sm:block">
            {node.fields.year}
          </span>
        )}

        {node.progress !== undefined && (
          <span className="shrink-0 tnum font-mono text-2xs text-ink-lo">
            {Math.round(node.progress * 100)}%
          </span>
        )}

        {/* The link itself, not a chevron: from this list the next action is
            usually "open the thing", not "open the record of the thing". */}
        {link && (
          <span className="shrink-0">
            <RecognisedBadge link={link} size="sm" showDetail={false} />
          </span>
        )}
      </div>
    </li>
  );
}

function authorLine(node: BrainNode): string | undefined {
  const { authors, author, venue } = node.fields;
  if (Array.isArray(authors) && authors.length) {
    const first = String(authors[0]);
    return authors.length > 1 ? `${first} et al.` : first;
  }
  if (typeof author === 'string' && author) return author;
  if (typeof venue === 'string' && venue) return venue;
  return undefined;
}
