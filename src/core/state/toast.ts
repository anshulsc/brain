import { create } from 'zustand';

/**
 * Toast state lives here rather than beside the component so the file that
 * exports <Toaster /> exports only components — otherwise React Fast Refresh
 * gives up on it and the whole tree remounts on every edit.
 *
 * Toasts appear on exactly two occasions (ADR 0002 §F7, reconciling Vault's
 * always-toast habit with DESIGN.md §7's "silence means it worked"):
 *
 *   1. the write can be undone, and the toast carries the Undo, or
 *   2. something failed and needs naming.
 *
 * A successful routine write shows nothing.
 */
export interface Toast {
  id: number;
  message: string;
  tone: 'neutral' | 'error';
  undo?: () => void;
}

interface ToastStore {
  toasts: Toast[];
  push: (t: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
}

export const MAX_TOASTS = 10;

let seq = 0;

export const useToasts = create<ToastStore>((set) => ({
  toasts: [],
  push: (t) => {
    set((s) => ({ toasts: [...s.toasts, { ...t, id: ++seq }].slice(-MAX_TOASTS) }));
  },
  dismiss: (id) => {
    set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
  },
}));

/** Fires only when there is something to take back. */
export function toastUndo(message: string, undo: () => void): void {
  useToasts.getState().push({ message, tone: 'neutral', undo });
}

export function toastError(message: string): void {
  useToasts.getState().push({ message, tone: 'error' });
}

/** The 8ms tap Vault uses on every commit. Not in any spec, and it is most of
 *  why logging on a phone feels instant (ADR 0002 §F7). */
export function haptic(): void {
  if ('vibrate' in navigator) {
    try {
      navigator.vibrate(8);
    } catch {
      /* unsupported — silently fine */
    }
  }
}

export const TOAST_DURATION = 5000;
