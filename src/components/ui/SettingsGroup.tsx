import type { ReactNode } from 'react';

import { cx } from '@/core/utils/cx';

/**
 * Orca-style SettingsGroup: heading sits outside a rounded hairline card,
 * with crisp horizontal rules separating aligned rows inside.
 */
export function SettingsGroup({
  title,
  description,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx('flex flex-col gap-2.5', className)}>
      {(title !== undefined || action !== undefined) && (
        <div className="flex items-end justify-between gap-3 px-0.5">
          <div className="min-w-0">
            {title !== undefined && (
              <h3 className="text-sm font-medium text-ink-hi leading-tight">{title}</h3>
            )}
            {description !== undefined && (
              <p className="mt-0.5 text-2xs text-ink-faint">{description}</p>
            )}
          </div>
          {action !== undefined && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div className="overflow-hidden rounded-md border border-hair bg-inset/50 divide-y divide-hair">
        {children}
      </div>
    </section>
  );
}

/** One aligned row inside a SettingsGroup card. */
export function SettingsRow({
  label,
  description,
  control,
  children,
  className,
}: {
  label?: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('px-4 py-3', className)}>
      {(label !== undefined || control !== undefined) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            {label !== undefined && (
              <div className="text-xs font-medium text-ink-hi">{label}</div>
            )}
            {description !== undefined && (
              <p className="mt-0.5 text-2xs text-ink-faint">{description}</p>
            )}
          </div>
          {control !== undefined && <div className="shrink-0">{control}</div>}
        </div>
      )}
      {children}
    </div>
  );
}
