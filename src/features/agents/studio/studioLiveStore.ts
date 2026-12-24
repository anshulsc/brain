import { create } from 'zustand';

export interface StudioCursorPosition {
  line: number;
  col: number;
  language: string;
}

interface StudioLiveState {
  liveTails: Readonly<Record<string, string>>;
  editorCursor: StudioCursorPosition | null;
  setTail: (dispatchId: string, tail: string) => void;
  deleteTail: (dispatchId: string) => void;
  pruneTails: (dispatchIds: ReadonlySet<string>) => void;
  setEditorCursor: (cursor: StudioCursorPosition | null) => void;
}

const MAX_LIVE_TAILS = 64;
const pendingTails = new Map<string, string>();
let flushTimer: number | null = null;

function flushTails(
  set: (updater: (state: StudioLiveState) => Partial<StudioLiveState>) => void,
): void {
  flushTimer = null;
  if (pendingTails.size === 0) return;
  const pending = Array.from(pendingTails);
  pendingTails.clear();
  set((state) => {
    const liveTails = { ...state.liveTails };
    for (const [id, tail] of pending) {
      Reflect.deleteProperty(liveTails, id);
      liveTails[id] = tail;
    }
    const ids = Object.keys(liveTails);
    if (ids.length > MAX_LIVE_TAILS) {
      for (const id of ids.slice(0, ids.length - MAX_LIVE_TAILS)) {
        Reflect.deleteProperty(liveTails, id);
      }
    }
    return { liveTails };
  });
}

export const useStudioLiveStore = create<StudioLiveState>((set) => ({
  liveTails: {},
  editorCursor: null,
  setTail: (dispatchId, tail) => {
    pendingTails.set(dispatchId, tail);
    if (flushTimer !== null) return;
    flushTimer = window.setTimeout(() => {
      flushTails(set);
    }, 80);
  },
  deleteTail: (dispatchId) => {
    pendingTails.delete(dispatchId);
    set((state) => {
      if (!(dispatchId in state.liveTails)) return {};
      const liveTails = { ...state.liveTails };
      Reflect.deleteProperty(liveTails, dispatchId);
      return { liveTails };
    });
  },
  pruneTails: (dispatchIds) => {
    const liveTails = { ...useStudioLiveStore.getState().liveTails };
    let changed = false;
    for (const id of Object.keys(liveTails)) {
      if (!dispatchIds.has(id)) {
        Reflect.deleteProperty(liveTails, id);
        changed = true;
      }
    }
    for (const id of pendingTails.keys()) {
      if (!dispatchIds.has(id)) pendingTails.delete(id);
    }
    if (changed) set({ liveTails });
  },
  setEditorCursor: (editorCursor) => { set({ editorCursor }); },
}));
