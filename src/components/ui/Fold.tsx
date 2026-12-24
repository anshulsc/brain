import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { cx } from '@/core/utils/cx';

/**
 * Content that opens to its own height instead of appearing. It is built the first
 * time it opens, then kept, and out of reach of the keyboard while closed.
 */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const [built, setBuilt] = useState(open);
  if (open && !built) setBuilt(true);
  return (
    <div className="fold" data-open={open ? '' : undefined} inert={!open}>
      <div>{built && children}</div>
    </div>
  );
}

/** The arrow on whatever opens a Fold. It turns rather than swapping for another icon. */
export function FoldChevron({ open, size = 12, className }: { open: boolean; size?: number; className?: string }) {
  return (
    <ChevronRight
      size={size}
      aria-hidden
      className={cx(
        'shrink-0 transition-transform duration-(--duration-std) ease-(--ease-out)',
        open && 'rotate-90',
        className,
      )}
    />
  );
}
