import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '@/core/utils/cx';
import { leaves } from '@/core/utils/motion';
import { isTopmostOverlay, mountOverlay, unmountOverlay } from '@/core/state/overlayStack';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Actions rendered on the title bar — edit, archive, close. */
  headerExtra?: ReactNode;
  /** 'sheet' is mobile; 'panel' is modal; 'inspector' leaves the page interactive. */
  variant?: 'dialog' | 'sheet' | 'panel' | 'inspector';
  /** An inspector with room for a full editor rather than a compact summary. */
  wide?: boolean;
  /** Shown in place of the plain title text. `title` still names the dialog. */
  heading?: ReactNode;
}

/**
 * One overlay primitive with three presentations. Escape closes the topmost
 * overlay only (lib/overlayStack.ts — mount order is not paint order), focus
 * is trapped, and focus returns to whatever opened it (CLAUDE.md §Code and UI).
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  headerExtra,
  variant = 'dialog',
  wide = false,
  heading,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const nonModal = variant === 'inspector';

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    restoreTo.current = document.activeElement as HTMLElement | null;
    const overlayId = mountOverlay();

    const focusables = () =>
      Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );

    // Prefer whatever asked for focus — the palette's search box, an editor's
    // first field. Falling back to "the first focusable" lands on a header
    // action like Archive, which is a bad thing to have highlighted by default.
    const wanted = panelRef.current?.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
    (wanted ?? focusables()[0])?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Only the topmost overlay answers. A panel sitting under the palette
        // hears this same keydown first and must leave it alone.
        if (!isTopmostOverlay(overlayId)) return;
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (nonModal || e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey, true);
    const prevOverflow = document.body.style.overflow;
    if (!nonModal) document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKey, true);
      unmountOverlay(overlayId);
      document.body.style.overflow = prevOverflow;
      const target = restoreTo.current;
      restoreTo.current = null;
      target?.focus();
    };
  }, [nonModal, open]);

  if (!open) return null;

  const shell =
    variant === 'sheet'
      ? 'from-edge inset-x-0 bottom-0 rounded-t-md max-h-[88dvh] safe-b'
      : variant === 'panel' || variant === 'inspector'
        ? cx(
            'from-right inset-y-0 right-0 max-w-full border-l',
            wide ? 'w-[min(1040px,calc(100vw-32px))]' : 'w-(--panel-w)',
          )
        : cx(
            'from-center left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md border',
            wide ? 'w-[min(760px,calc(100vw-32px))]' : 'w-[min(560px,calc(100vw-32px))]',
          );

  return createPortal(
    <div ref={leaves} className={cx('fixed inset-0 z-50', nonModal && 'pointer-events-none')}>
      {/* The scrim is not a button. As one it was a viewport-sized control
          named "Close" that sat outside the focus trap — announced by screen
          readers, reachable by no keyboard. Escape closes, and every dialog
          that needs a visible close control puts one in its header. */}
      {!nonModal && (
        <div
          aria-hidden
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
          className="glass-scrim surface absolute inset-0 bg-scrim"
        />
      )}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal={nonModal ? undefined : true}
        // Named by the visible heading rather than a duplicate string, so the
        // announced name and the read name cannot diverge.
        aria-labelledby={titleId}
        className={cx(
          'glass absolute bg-base border-hair shadow-(--shadow-overlay) surface',
          'flex flex-col overflow-hidden',
          nonModal && 'pointer-events-auto',
          shell,
        )}
      >
        <header className="flex items-center justify-between gap-4 px-4 h-12 border-b border-hair shrink-0">
          {heading !== undefined ? (
            <h2 id={titleId} aria-label={title} className="min-w-0">
              {heading}
            </h2>
          ) : (
            <h2 id={titleId} className="text-2xs uppercase tracking-[0.14em] text-ink-lo truncate">
              {title}
            </h2>
          )}
          {headerExtra}
        </header>
        <div className="min-h-0 grow overflow-y-auto px-4 py-4">{children}</div>
        {footer && (
          <footer className="flex items-center justify-end gap-2 px-4 h-14 border-t border-hair shrink-0">
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
