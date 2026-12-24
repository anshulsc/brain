import { type ReactNode } from 'react';
import { ArrowUpDown, Search } from 'lucide-react';

import { Input } from '@/components/ui/Field';
import { ToggleChip } from '@/components/ui/Chip';
import { deadlineLabel } from '@/core/utils/dates';
import { cx } from '@/core/utils/cx';

/**
 * The furniture every focus mode shares.
 *
 * A focus mode is one node type, shown the way that type actually gets worked
 * on: professors as a contact directory, applications as a deadline board,
 * reading as a queue. The Library shows all 141 nodes equally, which is right
 * for finding something and wrong for doing anything.
 */
export function FocusHeader({
  title,
  lede,
  count,
  total,
  query,
  onQuery,
  children,
}: {
  title: string;
  lede: string;
  count: number;
  total: number;
  query: string;
  onQuery: (next: string) => void;
  children?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-5 mb-9 animate-rise">
      <div className="flex items-end justify-between gap-6 flex-wrap">
        <div className="flex flex-col gap-2">
          <h1 className="font-display text-2xl leading-none">{title}</h1>
          <p className="text-sm text-ink-lo prose-col">{lede}</p>
        </div>
        <p className="text-xs text-ink-faint tnum">
          {count === total ? String(total) : `${String(count)} of ${String(total)}`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-xs grow">
          <Search
            size={14}
            strokeWidth={1.5}
            aria-hidden
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint pointer-events-none"
          />
          <Input
            value={query}
            placeholder="Filter"
            aria-label="Filter"
            className="pl-8"
            onChange={(e) => { onQuery(e.target.value); }}
          />
        </div>
        {children}
      </div>
    </header>
  );
}

export function SortBar<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <ArrowUpDown size={12} strokeWidth={1.5} aria-hidden className="text-ink-faint" />
      {options.map((o) => (
        <ToggleChip key={o.id} on={value === o.id} onClick={() => { onChange(o.id); }}>
          {o.label}
        </ToggleChip>
      ))}
    </div>
  );
}

/**
 * A deadline as a countdown, coloured only at the two ends that matter: red
 * when it has passed, amber inside a fortnight. Everything else is plain ink —
 * a directory where every row is coloured is a directory with no signal.
 */
export function Deadline({ iso }: { iso: unknown }) {
  if (typeof iso !== 'string' || !iso) return <span className="text-ink-faint">—</span>;
  const label = deadlineLabel(iso);
  const overdue = label?.includes('ago') ?? false;
  const soon = !overdue && /^in ([0-9]|1[0-4]) days$/.test(label ?? '');
  return (
    <span
      className={cx(
        'tnum text-2xs',
        overdue ? 'text-negative' : soon ? 'text-accent' : 'text-ink-lo',
      )}
      title={iso}
    >
      {label}
    </span>
  );
}

/** Four little bars — how ready a set of documents is, readable at a glance
 *  without four columns of the word "done". */
export function ReadyBar({ steps }: { steps: { label: string; done: boolean }[] }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <span
      className="inline-flex items-center gap-1"
      title={steps.map((s) => `${s.label}: ${s.done ? 'done' : 'not yet'}`).join(' · ')}
    >
      {steps.map((s) => (
        <span
          key={s.label}
          aria-hidden
          className={cx('block w-3 h-1 rounded-xs', s.done ? 'bg-positive' : 'bg-inset')}
        />
      ))}
      <span className="sr-only">
        {String(done)} of {String(steps.length)} ready
      </span>
    </span>
  );
}

export function Cell({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx('truncate text-xs text-ink-lo', className)}>{children}</span>;
}
