import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, MessageCircle, Minimize2, NotebookPen, X } from 'lucide-react';

import { IconButton } from '@/components/ui/Button';
import { cx } from '@/core/utils/cx';
import { useWorkspaceGeometry } from './useWorkspaceGeometry';

const IDLE_NOTES_UNMOUNT_MS = 60_000;

export type AssistantWorkspaceTab = 'chat' | 'notes';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  heading?: ReactNode;
  actions?: ReactNode;
  tab: AssistantWorkspaceTab;
  onTab: (tab: AssistantWorkspaceTab) => void;
  children: ReactNode;
  notes?: (active: boolean) => ReactNode;
}

/** A floating, non-modal Mac workspace. Only this card accepts pointer events. */
export function AssistantWorkspace({
  open,
  onClose,
  title,
  heading,
  actions,
  tab,
  onTab,
  children,
  notes,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);
  const focusWithin = useRef(false);
  const titleId = useId();
  const [notesVisited, setNotesVisited] = useState(tab === 'notes');
  const geometry = useWorkspaceGeometry();
  const { mode, rect } = geometry;

  const selectTab = (next: AssistantWorkspaceTab): void => {
    if (next === 'notes') setNotesVisited(true);
    onTab(next);
  };

  // Unmount idle Notebook (MDXEditor + Firestore listeners) 60 s after closing when not dirty (OPT-13).
  useEffect(() => {
    if (!notesVisited || (open && tab === 'notes')) return;
    let timer: number | null = null;
    const unmountWhenClean = (): void => {
      const hasDirty = panel.current?.querySelector('[data-notebook-dirty="true"]') !== null;
      if (!hasDirty) {
        setNotesVisited(false);
        return;
      }
      timer = window.setTimeout(unmountWhenClean, IDLE_NOTES_UNMOUNT_MS);
    };
    timer = window.setTimeout(unmountWhenClean, IDLE_NOTES_UNMOUNT_MS);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [notesVisited, open, tab]);

  useEffect(() => {
    if (!open) {
      if (focusWithin.current) restoreTo.current?.focus();
      focusWithin.current = false;
      return;
    }
    restoreTo.current = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      const wanted = Array.from(
        panel.current?.querySelectorAll<HTMLElement>('[data-autofocus]') ?? [],
      ).find((element) => element.getClientRects().length > 0);
      (
        wanted ?? panel.current?.querySelector<HTMLElement>('[data-workspace-close] button')
      )?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node))
        return;
      if (!panel.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const onFocus = (event: FocusEvent): void => {
      focusWithin.current =
        event.target instanceof Node && panel.current?.contains(event.target) === true;
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, [onClose, open]);

  const geometryKey = (event: KeyboardEvent<HTMLElement>, kind: 'move' | 'resize'): void => {
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? 48 : 12;
    geometry.nudge(kind, direction[0] * step, direction[1] * step);
  };

  const tabKey = (event: KeyboardEvent<HTMLButtonElement>, next: AssistantWorkspaceTab): void => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    selectTab(next);
    document.getElementById(`assistant-${next}-tab`)?.focus();
  };

  return createPortal(
    <section
      ref={panel}
      hidden={!open}
      role="region"
      aria-labelledby={titleId}
      aria-label="Brain assistant workspace"
      data-mode={mode}
      data-interacting={geometry.interacting ? '' : undefined}
      data-morphing={geometry.morphing ? '' : undefined}
      className="assistant-workspace glass fixed z-40 flex flex-col overflow-hidden border bg-base shadow-overlay"
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    >
      <header className="shrink-0">
        <div className="flex h-11 items-center gap-1 pl-3 pr-2.5 pt-1">
          <div
            tabIndex={0}
            role="group"
            aria-label="Move assistant workspace; use arrow keys"
            className="assistant-workspace-drag flex min-w-0 grow items-center rounded-xs px-1"
            onPointerDown={(event) => {
              geometry.startPointer('move', event);
            }}
            onPointerMove={geometry.movePointer}
            onPointerUp={geometry.endPointer}
            onPointerCancel={geometry.endPointer}
            onLostPointerCapture={geometry.endPointer}
            onKeyDown={(event) => {
              geometryKey(event, 'move');
            }}
          >
            <h2 id={titleId} aria-label={title} className="min-w-0 truncate">
              {heading ?? title}
            </h2>
          </div>
          <IconButton
            label={
              mode === 'compact' ? 'Expand assistant workspace' : 'Compact assistant workspace'
            }
            size="sm"
            onClick={() => {
              geometry.changeMode(mode === 'compact' ? 'expanded' : 'compact');
            }}
          >
            {mode === 'compact' ? (
              <Maximize2 size={14} strokeWidth={1.5} />
            ) : (
              <Minimize2 size={14} strokeWidth={1.5} />
            )}
          </IconButton>
          <span data-workspace-close>
            <IconButton label="Close assistant workspace" size="sm" onClick={onClose}>
              <X size={15} strokeWidth={1.5} />
            </IconButton>
          </span>
        </div>
        <div className="flex h-9 items-center justify-between gap-2 pl-3 pr-2.5">
          <div role="tablist" aria-label="Assistant workspace" className="glide relative flex items-center gap-1">
            <button
              id="assistant-chat-tab"
              type="button"
              role="tab"
              aria-selected={tab === 'chat'}
              aria-controls="assistant-chat-panel"
              tabIndex={tab === 'chat' ? 0 : -1}
              onClick={() => {
                selectTab('chat');
              }}
              onKeyDown={(event) => {
                tabKey(event, 'notes');
              }}
              className={cx(
                'press flex h-7 items-center gap-1.5 rounded-xs px-2.5 text-xs',
                tab === 'chat' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
              )}
            >
              <MessageCircle size={13} strokeWidth={1.5} aria-hidden /> Chat
            </button>
            <button
              id="assistant-notes-tab"
              type="button"
              role="tab"
              aria-selected={tab === 'notes'}
              aria-controls="assistant-notes-panel"
              tabIndex={tab === 'notes' ? 0 : -1}
              onClick={() => {
                selectTab('notes');
              }}
              onKeyDown={(event) => {
                tabKey(event, 'chat');
              }}
              className={cx(
                'press flex h-7 items-center gap-1.5 rounded-xs px-2.5 text-xs',
                tab === 'notes' ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:text-ink-hi',
              )}
            >
              <NotebookPen size={13} strokeWidth={1.5} aria-hidden /> Notes
            </button>
          </div>
          {tab === 'chat' && actions}
        </div>
      </header>

      <div
        id="assistant-chat-panel"
        role="tabpanel"
        aria-labelledby="assistant-chat-tab"
        hidden={tab !== 'chat'}
        className="assistant-tab-panel surface flex min-h-0 flex-1 flex-col"
      >
        {children}
      </div>
      <div
        id="assistant-notes-panel"
        role="tabpanel"
        aria-labelledby="assistant-notes-tab"
        hidden={tab === 'chat'}
        className="assistant-tab-panel assistant-notes surface flex min-h-0 flex-1 flex-col"
      >
        {notesVisited && notes !== undefined ? (
          notes(open && tab === 'notes')
        ) : (
          <div className="grid flex-1 place-items-center p-8 text-center">
            <div className="flex max-w-72 flex-col items-center gap-2">
              <NotebookPen size={22} strokeWidth={1.25} className="text-accent" aria-hidden />
              <p className="font-display text-lg text-ink-hi">Notes</p>
              <p className="text-xs text-ink-lo">
                The notebook connects here. Expand the workspace for a wide editor.
              </p>
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        aria-label="Resize assistant workspace; use arrow keys"
        title="Resize · Arrow keys"
        className="assistant-workspace-resize absolute bottom-0 right-0 size-6 text-ink-faint hover:text-ink-lo"
        onPointerDown={(event) => {
          geometry.startPointer('resize', event);
        }}
        onPointerMove={geometry.movePointer}
        onPointerUp={geometry.endPointer}
        onPointerCancel={geometry.endPointer}
        onLostPointerCapture={geometry.endPointer}
        onKeyDown={(event) => {
          geometryKey(event, 'resize');
        }}
      >
        <span aria-hidden className="absolute bottom-1 right-1 size-2.5 rounded-br-sm border-b border-r border-current" />
      </button>
    </section>,
    document.body,
  );
}
