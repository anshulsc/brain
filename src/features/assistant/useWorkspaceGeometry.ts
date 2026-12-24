import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import {
  clampWorkspaceRect,
  moveWorkspaceRect,
  resizeWorkspaceRect,
  restoreWorkspacePreferences,
  type WorkspaceMode,
  type WorkspaceRect,
  type WorkspaceViewport,
} from './workspaceGeometry';

const STORAGE_KEY = 'brain_assistant_workspace';
const PERSIST_DELAY_MS = 180;
/** Outlasts --duration-route, which .assistant-workspace[data-morphing] moves on. */
const MORPH_MS = 400;
type Interaction = {
  kind: 'move' | 'resize';
  pointerId: number;
  x: number;
  y: number;
  mode: WorkspaceMode;
  start: WorkspaceRect;
  viewport: WorkspaceViewport;
};

function viewport(): WorkspaceViewport {
  const root = document.documentElement;
  const titlebar = Number.parseFloat(getComputedStyle(root).getPropertyValue('--titlebar-h')) || 0;
  return { width: window.innerWidth, height: window.innerHeight, topInset: titlebar };
}

function initialPreferences() {
  try {
    return restoreWorkspacePreferences(localStorage.getItem(STORAGE_KEY), viewport());
  } catch {
    return restoreWorkspacePreferences(null, viewport());
  }
}

export function useWorkspaceGeometry() {
  const [preferences, setPreferences] = useState(initialPreferences);
  const [interacting, setInteracting] = useState(false);
  /** Only a change of mode glides; dragging, resizing and window clamps must track exactly. */
  const [morphing, setMorphing] = useState(false);
  const interaction = useRef<Interaction | null>(null);
  const mode = preferences.mode;
  const rect = preferences.frames[mode];

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
      } catch {
        // A blocked preference store must not make the workspace unusable.
      }
    }, PERSIST_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [preferences]);

  useEffect(() => {
    const fit = (): void => {
      const nextViewport = viewport();
      setPreferences((current) => ({
        ...current,
        frames: {
          compact: clampWorkspaceRect(current.frames.compact, 'compact', nextViewport),
          expanded: clampWorkspaceRect(current.frames.expanded, 'expanded', nextViewport),
        },
      }));
    };
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
    };
  }, []);

  useEffect(() => {
    if (!morphing) return;
    const timer = window.setTimeout(() => { setMorphing(false); }, MORPH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [morphing]);

  const changeMode = useCallback((next: WorkspaceMode) => {
    setMorphing(true);
    setPreferences((current) => ({ ...current, mode: next }));
  }, []);

  const startPointer = useCallback(
    (kind: Interaction['kind'], event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || interaction.current !== null) return;
      event.preventDefault();
      setMorphing(false);
      event.currentTarget.setPointerCapture(event.pointerId);
      interaction.current = {
        kind,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        mode,
        start: rect,
        viewport: viewport(),
      };
      setInteracting(true);
    },
    [mode, rect],
  );

  const movePointer = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const active = interaction.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.x;
    const dy = event.clientY - active.y;
    const next =
      active.kind === 'move'
        ? moveWorkspaceRect(active.start, active.mode, active.viewport, dx, dy)
        : resizeWorkspaceRect(active.start, active.mode, active.viewport, dx, dy);
    setPreferences((current) => ({
      ...current,
      frames: { ...current.frames, [active.mode]: next },
    }));
  }, []);

  const endPointer = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (interaction.current?.pointerId !== event.pointerId) return;
    interaction.current = null;
    setInteracting(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const nudge = useCallback((kind: Interaction['kind'], dx: number, dy: number) => {
    setPreferences((current) => {
      const start = current.frames[current.mode];
      const next =
        kind === 'move'
          ? moveWorkspaceRect(start, current.mode, viewport(), dx, dy)
          : resizeWorkspaceRect(start, current.mode, viewport(), dx, dy);
      return { ...current, frames: { ...current.frames, [current.mode]: next } };
    });
  }, []);

  return { mode, rect, interacting, morphing, changeMode, startPointer, movePointer, endPointer, nudge };
}
