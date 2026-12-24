import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

import { TOAST_DURATION, useToasts, type Toast } from '@/core/state/toast';
import { cx } from '@/core/utils/cx';
import { leaves } from '@/core/utils/motion';
import { useListMotion } from '@/hooks/useListMotion';

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useToasts((s) => s.dismiss);
  const isError = toast.tone === 'error';

  useEffect(() => {
    const t = setTimeout(() => {
      dismiss(toast.id);
    }, TOAST_DURATION);
    return () => {
      clearTimeout(t);
    };
  }, [toast.id, dismiss]);

  return (
    <div
      ref={leaves}
      role={isError ? 'alert' : 'status'}
      className={cx(
        'glass pointer-events-auto flex min-h-10 max-w-sm items-center gap-2.5 rounded-md border bg-raised px-3 py-2 shadow-(--shadow-overlay) surface from-below',
        isError ? 'border-negative/45' : 'border-soft',
      )}
    >
      {isError ? (
        <AlertCircle size={14} className="shrink-0 text-negative" aria-hidden />
      ) : (
        <CheckCircle2 size={14} className="shrink-0 text-positive" aria-hidden />
      )}
      <span className={cx('min-w-0 flex-1 text-xs', isError ? 'text-ink-hi' : 'text-ink')}>
        {toast.message}
      </span>
      {toast.undo && (
        <button
          type="button"
          onClick={() => {
            toast.undo?.();
            dismiss(toast.id);
          }}
          className="shrink-0 rounded-xs px-2 py-1 text-2xs font-medium text-accent transition-colors duration-(--duration-micro) hover:bg-accent-soft"
        >
          Undo
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => { dismiss(toast.id); }}
        className="grid size-6 shrink-0 place-items-center rounded-xs text-ink-faint transition-colors hover:bg-base hover:text-ink-hi"
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}

/** Orca-style bottom-right notice stack on desktop (stays clear of Chat/IDE composers). */
export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const stack = useListMotion<HTMLDivElement>();

  return createPortal(
    <div
      ref={stack}
      className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2 safe-b md:left-auto md:right-5 md:translate-x-0 md:items-end"
    >
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>,
    document.body,
  );
}
