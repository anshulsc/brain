import { useEffect, useRef, useState } from 'react';
import { ChevronDown, LayoutGrid } from 'lucide-react';
import { BrandMark } from '@/components/icons/BrandMark';
import { cx } from '@/core/utils/cx';
import { leaves } from '@/core/utils/motion';
import {
  COMPANION_APPS,
  CURRENT_APP,
  nextSwitcherOpen,
  SWITCHER_PILL_ID,
  type CompanionApp,
} from '@/core/state/switcher';

const APP_NAME = (import.meta.env.VITE_APP_NAME || 'Brain').trim();

function dotClassFor(id: string): string {
  if (id === 'gym') return 'bg-app-gym';
  if (id === 'vault') return 'bg-app-vault';
  return 'bg-accent';
}

function Brand() {
  return (
    <span className="flex items-center gap-2 font-display text-xl leading-none text-ink-hi">
      <BrandMark className="h-6 w-auto" />
      {APP_NAME}
    </span>
  );
}

/**
 * Optional companion app launcher.
 *
 * When `VITE_COMPANION_APPS` is configured with multiple apps, renders an
 * interactive dropdown in the mobile bar or desktop icon rail. When unconfigured
 * (default open-source setup), renders a clean brand label on mobile and nothing
 * extra in the rail.
 */
export function AppSwitcher({
  placement,
  apps = COMPANION_APPS,
}: {
  placement: 'bar' | 'rail';
  apps?: readonly CompanionApp[];
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = `${SWITCHER_PILL_ID}-${placement}`;

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(nextSwitcherOpen(true, 'tap-outside'));
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(nextSwitcherOpen(true, 'escape'));
      triggerRef.current?.focus();
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (apps.length <= 1) {
    if (placement === 'rail') return null;
    return <Brand />;
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label="Switch companion app"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          setOpen(nextSwitcherOpen(open, 'peek-tap'));
        }}
        className={cx(
          'flex items-center gap-1.5 rounded-sm text-ink-hi transition-colors duration-(--duration-micro)',
          placement === 'bar'
            ? 'h-10 -ml-2 px-2 active:bg-raised'
            : 'justify-center size-9 text-ink-faint hover:text-ink',
        )}
      >
        {placement === 'bar' ? (
          <>
            <Brand />
            <ChevronDown
              size={14}
              strokeWidth={2}
              aria-hidden
              className={cx('text-ink-lo transition-transform duration-(--duration-std)', open && 'rotate-180')}
            />
          </>
        ) : (
          <LayoutGrid size={17} strokeWidth={1.5} aria-hidden />
        )}
      </button>
      {open && (
        <nav
          ref={leaves}
          id={menuId}
          aria-label="Companion apps"
          className={cx(
            'glass absolute z-50 w-56 p-1.5 flex flex-col gap-0.5 rounded-md bg-raised border border-soft shadow-overlay surface from-below',
            placement === 'bar' ? 'left-0 top-full mt-1' : 'left-full top-0 ml-2',
          )}
        >
          {apps.map((app) => {
            const current = app.id === CURRENT_APP;
            return (
              <a
                key={app.id}
                href={app.url}
                {...(current ? { 'aria-current': 'page' as const } : {})}
                className={cx(
                  'grid grid-cols-[10px_1fr] items-center gap-x-3 min-h-12 px-3 py-2 rounded-sm no-underline',
                  'transition-colors duration-(--duration-micro)',
                  current ? 'bg-base' : 'hover:bg-base',
                )}
              >
                <span aria-hidden className={cx('row-span-2 size-2.5 rounded-full', dotClassFor(app.id))} />
                <span className="text-sm font-semibold text-ink-hi leading-tight">{app.name}</span>
                {app.note && (
                  <span className="col-start-2 text-xs text-ink-lo leading-tight">{app.note}</span>
                )}
              </a>
            );
          })}
        </nav>
      )}
    </div>
  );
}
