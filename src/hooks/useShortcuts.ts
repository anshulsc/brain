import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { openCapture, openNewNode, openSettings, toggleAssistant, useUi } from '@/core/state/ui';
import { GO_TO } from '@/core/utils/keymap';
import { onDesktopCommand } from '@/core/desktop/desktop';

/**
 * The global keyboard map (CLAUDE.md §Code and UI — keyboard first).
 *
 *   ⌘K / Ctrl-K   jump to anything
 *   ⌘J / Ctrl-J   toggle the assistant workspace
 *   C             capture
 *   N             new node
 *   /             jump, focused on search
 *   G then a letter  go to Today / Graph / Everything / Focus / Inbox
 *   ?             show the map
 *   Esc           close whatever is open
 *
 * The map itself lives in `src/lib/keymap.ts` so the handler, the `?` overlay
 * and `memory/SHORTCUTS.md` cannot drift apart.
 *
 * Bare letters are ignored while typing: a shortcut that fires inside a
 * textarea is not a shortcut, it is a bug that eats a sentence.
 */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function useShortcuts(): {
  paletteOpen: boolean;
  /** Touch has no ⌘K. The mobile bar calls this, which is the only way the
   *  palette — and therefore search, export and the theme — is reachable on a
   *  phone at all. */
  openPalette: () => void;
  closePalette: () => void;
  keysOpen: boolean;
  openKeys: () => void;
  closeKeys: () => void;
} {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const navigate = useNavigate();
  /** Set by `G`, cleared by the next key or after a second. */
  const pendingGo = useRef<number | null>(null);

  useEffect(
    () =>
      onDesktopCommand((command) => {
        if (command.startsWith('go:')) {
          void navigate(command.slice(3));
          return;
        }
        switch (command) {
          case 'capture':
            openCapture();
            break;
          case 'new-node':
            openNewNode();
            break;
          case 'palette':
            setPaletteOpen(true);
            break;
          case 'assistant':
            toggleAssistant();
            break;
          case 'settings':
            openSettings();
            break;
          case 'shortcuts':
            setKeysOpen((open) => !open);
            break;
        }
      }),
    [navigate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        toggleAssistant();
        return;
      }

      if (isTyping(e.target) || e.altKey || mod) return;

      // The second half of a `G` chord.
      if (pendingGo.current !== null) {
        window.clearTimeout(pendingGo.current);
        pendingGo.current = null;
        const target = GO_TO[e.key.toLowerCase()];
        if (target) {
          e.preventDefault();
          void navigate(target.to);
          return;
        }
      }

      const key = e.key.toLowerCase();
      if (key === 'g') {
        pendingGo.current = window.setTimeout(() => {
          pendingGo.current = null;
        }, 1000);
        return;
      }
      if (key === 'c') {
        e.preventDefault();
        openCapture();
        return;
      }
      if (key === 'n') {
        e.preventDefault();
        openNewNode();
        return;
      }
      if (key === '/') {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (key === '?') {
        e.preventDefault();
        setKeysOpen((open) => !open);
        return;
      }
      if (e.key === 'Escape') {
        useUi.getState().closeNode();
        setPaletteOpen(false);
        setKeysOpen(false);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (pendingGo.current !== null) window.clearTimeout(pendingGo.current);
    };
  }, [navigate]);

  const openPalette = useCallback(() => {
    setPaletteOpen(true);
  }, []);
  const closePalette = useCallback(() => {
    setPaletteOpen(false);
  }, []);
  const openKeys = useCallback(() => {
    setKeysOpen(true);
  }, []);
  const closeKeys = useCallback(() => {
    setKeysOpen(false);
  }, []);

  return {
    paletteOpen,
    openPalette,
    closePalette,
    keysOpen,
    openKeys,
    closeKeys,
  };
}
