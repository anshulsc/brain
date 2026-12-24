import { lazy, Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Plus, Search, Settings2 } from 'lucide-react';

import { cx } from '@/core/utils/cx';
import { AppSwitcher } from '@/components/AppSwitcher';
import { BackButton } from '@/components/BackButton';
import {
  AgentsIcon,
  CalendarIcon,
  ChatIcon,
  FocusIcon,
  GardenIcon,
  GraphIcon,
  HandsFreeIcon,
  LibraryIcon,
  MorningIcon,
  ReviewIcon,
  SharedIcon,
  TimelineIcon,
  TodayIcon,
} from '@/components/icons/NavIcons';
import { SyncBadge } from '@/components/SyncBadge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useShortcuts } from '@/hooks/useShortcuts';
import { openAssistant, openCapture, openSettings, useUi } from '@/core/state/ui';
import { useSession } from '@/core/state/session';
import { handsFreeBridge } from '@/core/desktop/handsfreeBridge';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';

// Lazy, and mounted only once something is actually open: these read Firestore,
// and a static import would pull the SDK into the login shell (ADR 0001 §6).
const Overlays = lazy(() => import('@/components/Overlays'));
const AssistantRuntime =
  import.meta.env.VITE_DESKTOP === 'true'
    ? lazy(() => import('@/features/assistant/AssistantRuntime'))
    : null;
const AssistantNotebook =
  import.meta.env.VITE_DESKTOP === 'true'
    ? lazy(() => import('@/features/notebook').then((module) => ({ default: module.Notebook })))
    : null;
// Same reason, mounted on its own condition: a session runs whether or not an
// overlay is open, and its bar has to stay visible the whole time.
// Renders nothing; keeps shared access in step with what was shared (ADR 0007).
const ShareSync = lazy(() => import('@/features/sharing/ShareSync'));
const KnowledgeSnapshotSync =
  import.meta.env.VITE_DESKTOP === 'true'
    ? lazy(() => import('@/components/KnowledgeSnapshotSync').then((module) => ({ default: module.KnowledgeSnapshotSync })))
    : null;
const WidgetSync =
  import.meta.env.VITE_DESKTOP === 'true'
    ? lazy(() => import('@/features/widgets/WidgetSync').then((module) => ({ default: module.WidgetSync })))
    : null;
const SessionBar = lazy(() =>
  import('@/features/session/SessionBar').then((m) => ({ default: m.SessionBar })),
);

/**
 * DESIGN.md §6. Desktop: a 56px icon rail, never a hamburger. Mobile: a bottom
 * bar of four destinations around a centre capture button, thumb-reachable.
 *
 * The shell also hosts the three global overlays — node detail, capture, and
 * the ⌘K palette — so that any row anywhere in the app opens a node with one
 * call and no prop threading.
 *
 * Every destination in the rail is now built.
 */
const DESTINATIONS = [
  { to: '/', label: 'Today', icon: TodayIcon, end: true },
  { to: '/morning', label: 'Morning cards', icon: MorningIcon, end: true },
  { to: '/focus', label: 'Focus', icon: FocusIcon, end: false },
  { to: '/library', label: 'Everything', icon: LibraryIcon, end: false },
  { to: '/graph', label: 'Graph', icon: GraphIcon, end: true },
  { to: '/garden', label: 'Garden', icon: GardenIcon, end: true },
  { to: '/timeline', label: 'Timeline', icon: TimelineIcon, end: true },
  ...(import.meta.env.VITE_DESKTOP === 'true'
    ? [
        { to: '/calendar', label: 'Calendar', icon: CalendarIcon, end: true } as const,
        { to: '/agents', label: 'Agent Studio', icon: AgentsIcon, end: true } as const,
      ]
    : []),
  { to: '/review', label: 'Review', icon: ReviewIcon, end: true },
  { to: '/shared', label: 'Shared', icon: SharedIcon, end: true },
] as const;

/**
 * The phone bar (ASCA v2 family capsule): four destinations around the
 * capture button. Search moved to the phone top bar beside the brand — with
 * Morning cards added the bar had six children in a five-column grid, and
 * Search wrapped onto a second row under Today.
 *
 * History of the choice:
 * This used to be Today / Focus / Everything / Timeline, justified by a comment
 * saying Graph and Review were "reachable from ⌘K and `G G` / `G V`" — which is
 * true of a keyboard and false of a phone. A phone could not open the palette
 * at all, so search, the theme, the area pages and the JSON export were all
 * quietly desktop-only. CLAUDE.md §Code and UI: mobile is not a scaled-down desktop.
 *
 * Search is the one control that reaches everything else — every
 * destination, every area, capture, new node, export and the theme are all
 * commands inside it — so it lives permanently in the phone top bar. Timeline
 * and Review are look-back surfaces, one tap away inside it.
 * The graph and the garden are both canvases wider than a phone; they are
 * reachable from search, and pinch-zoomable once open.
 */
const MOBILE = DESTINATIONS.filter(
  (d) =>
    d.to !== '/graph' &&
    d.to !== '/garden' &&
    d.to !== '/review' &&
    d.to !== '/timeline' &&
    d.to !== '/calendar' &&
    d.to !== '/agents' &&
    d.to !== '/shared',
);

function useActiveAgentCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const orch = window.brainOrch;
    if (import.meta.env.VITE_DESKTOP !== 'true' || !orch) return;
    let live = true;
    const sync = (): void => {
      void orch.listRuns().then((runs) => {
        if (live) setCount(runs.filter((r) => r.status === 'active').length);
      }).catch(() => undefined);
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        sync();
      }, 250);
    };
    sync();
    const off = orch.onEvent((event) => {
      if (event.kind === 'run-updated' || event.kind === 'run-deleted' || event.kind === 'gate-opened') {
        schedule();
      }
    });
    return () => {
      live = false;
      off();
      if (timer) clearTimeout(timer);
    };
  }, []);
  return count;
}

export function Shell() {
  const { paletteOpen, openPalette, closePalette, keysOpen, closeKeys } = useShortcuts();
  const nodeOpen = useUi((s) => s.openNodeId !== null);
  const captureOpen = useUi((s) => s.captureOpen);
  const newNodeOpen = useUi((s) => s.newNodeOpen);
  const settingsOpen = useUi((s) => s.settingsOpen);
  const assistantOpen = useUi((s) => s.assistantOpen);
  const anyOverlay =
    nodeOpen || captureOpen || newNodeOpen || settingsOpen || paletteOpen || keysOpen;
  const sessionRunning = useSession((s) => s.running !== null);
  const activeAgentCount = useActiveAgentCount();
  const { pathname } = useLocation();

  return (
    <div className="min-h-dvh flex">
      {/* Desktop rail */}
      <nav
        aria-label="Sections"
        className="glass-rail glide hidden md:flex flex-col items-center gap-1 w-(--rail-w) shrink-0 border-r border-hair py-3 safe-t sticky top-0 h-dvh"
      >
        <div className="mb-1.5 flex flex-col items-center gap-1">
          <AppSwitcher placement="rail" />
          <BackButton />
        </div>
        <button
          type="button"
          aria-label="Jump & Search (⌘K)"
          title="Jump & Search · ⌘K"
          onClick={openPalette}
          className="press grid place-items-center size-9 rounded-xs text-ink-faint hover:text-ink-hi hover:bg-raised/60"
        >
          <Search size={16} strokeWidth={1.5} />
        </button>
        <div className="my-1 h-px w-5 bg-hair" aria-hidden />
        {DESTINATIONS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            aria-label={label}
            {...(import.meta.env.VITE_DESKTOP === 'true' ? {} : { title: label })}
            className={({ isActive }) =>
              cx(
                'press group relative grid place-items-center size-9 rounded-xs',
                isActive ? 'text-ink-hi bg-raised' : 'text-ink-faint hover:text-ink',
              )
            }
          >
            <Icon size={17} />
            {to === '/agents' && activeAgentCount > 0 && (
              <span
                aria-label={`${String(activeAgentCount)} active agent runs`}
                className="absolute right-1.5 top-1.5 size-2 animate-pulse rounded-full bg-accent ring-2 ring-base"
              />
            )}
          </NavLink>
        ))}
        <div className="my-1 h-px w-5 bg-hair" aria-hidden />
        <button
          type="button"
          aria-label="Capture (C)"
          title="Capture · C"
          onClick={() => {
            openCapture();
          }}
          className="press grid place-items-center size-9 rounded-xs text-ink-faint hover:text-accent"
        >
          <Plus size={17} strokeWidth={1.5} />
        </button>
        {import.meta.env.VITE_DESKTOP === 'true' && (
          <>
            <button
              type="button"
              aria-label="Ask Brain Chat (⌘J)"
              title="Brain Chat · ⌘J"
              onClick={() => {
                openAssistant();
              }}
              className={cx(
                'press grid place-items-center size-9 rounded-xs',
                assistantOpen ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <ChatIcon size={17} />
            </button>
            <button
              type="button"
              aria-label="Talk to Brain hands-free (⌃⌥J)"
              title="Hands-free Brain · ⌃⌥J"
              onClick={() => {
                void handsFreeBridge().summon();
              }}
              className="press grid place-items-center size-9 rounded-xs text-ink-faint hover:text-accent"
            >
              <HandsFreeIcon size={17} />
            </button>
          </>
        )}
        <div className="mt-auto flex flex-col items-center gap-1">
          <button
            type="button"
            aria-label="Settings (⌘,)"
            title="Settings · ⌘,"
            onClick={() => { openSettings(); }}
            className={cx(
              'press grid place-items-center size-9 rounded-xs',
              settingsOpen ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
            )}
          >
            <Settings2 size={16} strokeWidth={1.5} />
          </button>
          <ThemeToggle />
          <SyncBadge />
        </div>
      </nav>

      <main className="grow min-w-0 bg-void pb-[calc(var(--tabbar-clearance)+env(safe-area-inset-bottom,0px))] md:pb-0">
        {/* Phone top bar: the brand is the ASCA switcher; search sits beside
            it (every command, area and destination is inside it). */}
        <header className="md:hidden sticky top-0 z-30 safe-t bg-void/90 backdrop-blur-sm">
          <div className="h-(--topbar-h) px-5 flex items-center justify-between">
            <div className="flex items-center gap-1">
              <BackButton className="-ml-2" />
              <AppSwitcher placement="bar" />
            </div>
            <button
              type="button"
              aria-label="Search everything"
              onClick={openPalette}
              className="press grid place-items-center size-10 -mr-2 rounded-sm text-ink-lo active:text-ink-hi active:bg-raised"
            >
              <Search size={19} strokeWidth={1.5} aria-hidden />
            </button>
          </div>
        </header>
        {/* Each screen eases in; the key is what replays it on a change of route. */}
        <div key={pathname} className="route-in">
          <Outlet />
        </div>
      </main>

      {/* Mobile bar — four destinations plus the centre capture button */}
      <nav
        aria-label="Sections"
        className="glide phone-bar md:hidden fixed z-40 inset-x-(--tabbar-inset) bottom-[calc(var(--tabbar-lift)+env(safe-area-inset-bottom,0px))] h-(--tabbar-h) px-1.5 rounded-(--radius-tabbar) bg-base/95 backdrop-blur-sm border border-hair shadow-overlay grid grid-cols-5 items-center"
      >
        {MOBILE.slice(0, 2).map(({ to, label, icon: Icon, end }) => (
          <MobileTab key={to} to={to} label={label} Icon={Icon} end={end} />
        ))}
        <button
          type="button"
          aria-label="Capture"
          onClick={() => {
            openCapture();
          }}
          className="justify-self-center grid place-items-center size-(--action-size) -translate-y-2 rounded-full bg-accent text-void shadow-overlay press"
        >
          <Plus size={22} strokeWidth={2} />
        </button>
        {MOBILE.slice(2).map(({ to, label, icon: Icon, end }) => (
          <MobileTab key={to} to={to} label={label} Icon={Icon} end={end} />
        ))}
      </nav>

      <Suspense fallback={null}>
        <ShareSync />
      </Suspense>

      {sessionRunning && (
        <Suspense fallback={null}>
          <SessionBar />
        </Suspense>
      )}

      {AssistantRuntime && (
        <Suspense fallback={null}>
          <PaneErrorBoundary title="Assistant runtime">
          <AssistantRuntime
            notes={(active) =>
              AssistantNotebook ? (
                <Suspense
                  fallback={
                    <div className="grid flex-1 place-items-center text-xs text-ink-faint">
                      Opening the notebook…
                    </div>
                  }
                >
                  <AssistantNotebook active={active} />
                </Suspense>
              ) : undefined
            }
          />
          </PaneErrorBoundary>
        </Suspense>
      )}

      {KnowledgeSnapshotSync && (
        <Suspense fallback={null}>
          <KnowledgeSnapshotSync />
        </Suspense>
      )}

      {WidgetSync && (
        <Suspense fallback={null}>
          <WidgetSync />
        </Suspense>
      )}

      {anyOverlay && (
        <Suspense fallback={null}>
          <PaneErrorBoundary title="Workspace overlays">
            <Overlays
              paletteOpen={paletteOpen}
              closePalette={closePalette}
              keysOpen={keysOpen}
              closeKeys={closeKeys}
            />
          </PaneErrorBoundary>
        </Suspense>
      )}
    </div>
  );
}

function MobileTab({
  to,
  label,
  Icon,
  end,
}: {
  to: string;
  label: string;
  Icon: typeof TodayIcon;
  end: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx(
          'press group grid h-full w-full place-content-center place-items-center gap-0.5',
          isActive ? 'text-ink-hi' : 'text-ink-faint',
        )
      }
    >
      <Icon size={18} />
      <span className="text-[10px] leading-none">
        {label === 'Morning cards' ? 'Morning' : label}
      </span>
    </NavLink>
  );
}
