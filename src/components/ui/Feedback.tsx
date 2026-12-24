import type { CSSProperties, ReactNode } from 'react';
import { cx } from '@/core/utils/cx';

/**
 * Skeleton, Empty, and ErrorState. Every list view ships all three in the same
 * commit as the feature (CLAUDE.md §Code and UI) — never "later".
 */

/** Breathes rather than shimmers; no sweeping gradient (DESIGN.md §7). */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={cx('bg-raised rounded-xs animate-skeleton', className)} style={style} />;
}

/** Rows of a table, at the real row height, so nothing shifts on load. */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 h-8 border-b border-hair px-3">
          <Skeleton className="size-1.5 rounded-full" />
          <Skeleton className="h-3 grow" style={{ maxWidth: `${String(70 - i * 6)}%` }} />
          <Skeleton className="h-3 w-16" />
        </div>
      ))}
    </div>
  );
}

interface EmptyProps {
  icon?: ReactNode;
  /** One line, set in the display serif. Not a paragraph of apology. */
  title: string;
  action?: ReactNode;
}

/** DESIGN.md §8: an icon, a single line in the serif, and one action. */
export function Empty({ icon, title, action }: EmptyProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-16 px-6 text-center">
      {icon && <div className="text-ink-faint [&>svg]:size-6">{icon}</div>}
      <p className="font-display text-lg text-ink-lo">{title}</p>
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 px-6 text-center">
      <p className="font-display text-lg text-ink-lo">Something did not load</p>
      <p className="text-xs text-ink-faint max-w-[42ch]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="text-xs text-accent hover:underline underline-offset-4"
        >
          Try again
        </button>
      )}
    </div>
  );
}
