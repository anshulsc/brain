import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx } from '@/core/utils/cx';

type Variant = 'accent' | 'quiet' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  // The one accent. If a screen shows more than three of these, two are wrong.
  accent: 'bg-accent text-void hover:bg-accent/90 border-transparent',
  quiet: 'bg-raised text-ink-hi border-hair hover:border-soft hover:bg-base',
  ghost: 'bg-transparent text-ink border-transparent hover:text-ink-hi hover:bg-raised',
  danger: 'bg-transparent text-negative border-hair hover:bg-negative/10 hover:border-negative/40',
};

const SIZES: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-2xs gap-1.5',
  md: 'h-9 px-3.5 text-xs gap-2',
  lg: 'h-11 px-5 text-sm gap-2',
};

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  children?: ReactNode;
}

export function Button({
  variant = 'quiet',
  size = 'md',
  className,
  type = 'button',
  children,
  ...rest
}: Props) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex items-center justify-center border font-medium',
        // radius-xs, not a pill: DESIGN.md §4
        'press rounded-xs',
        'disabled:cursor-not-allowed disabled:opacity-40',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

interface IconProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required — an icon alone tells a screen reader nothing (CLAUDE.md §Code and UI). */
  label: string;
  size?: Size;
  children: ReactNode;
}

export function IconButton({ label, size = 'md', className, children, ...rest }: IconProps) {
  const box = size === 'sm' ? 'size-7' : size === 'lg' ? 'size-11' : 'size-9';
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'inline-grid place-items-center rounded-xs border border-transparent',
        'press text-ink-lo hover:text-ink-hi hover:bg-raised',
        'disabled:cursor-not-allowed disabled:opacity-40',
        box,
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
