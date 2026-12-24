import { create } from 'zustand';
import type { NodeType } from '@/types/node';

/**
 * UI-only state (ARCHITECTURE.md §5 — Zustand holds panels, filters and the command
 * palette; Firestore holds everything real).
 *
 * The open node lives here rather than in a route param so that opening a node
 * from a table row, a graph node, a search result or an edge chip is the same
 * one-line call, and so closing it does not push a history entry per click.
 * The back button still works: the host pushes a `#node` hash while open.
 */
export interface AgentLaunchRequest {
  id: number;
  nodeId: string;
  title: string;
  spec: string;
}

interface UiStore {
  /** The node whose detail panel is open, or null. */
  openNodeId: string | null;
  /** True when the panel should mount straight into edit mode. */
  openInEdit: boolean;
  captureOpen: boolean;
  /** Text the capture box opens with — the "prefill, do not interrogate" rule. */
  capturePrefill: string;
  newNodeOpen: boolean;
  /** What the new-item form starts on. */
  newNodeType: NodeType;
  /** Native application preferences. */
  settingsOpen: boolean;
  /** The Mac app's floating assistant workspace. It starts closed. */
  assistantOpen: boolean;
  assistantTab: 'chat' | 'notes';
  notebookRequest: { id: number; name: string } | null;
  agentLaunchRequest: AgentLaunchRequest | null;

  openNode: (id: string, opts?: { edit?: boolean }) => void;
  closeNode: () => void;
  openCapture: (prefill?: string) => void;
  closeCapture: () => void;
  openNewNode: (type?: NodeType) => void;
  closeNewNode: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  openAssistant: () => void;
  closeAssistant: () => void;
  toggleAssistant: () => void;
  setAssistantTab: (tab: 'chat' | 'notes') => void;
  openNotebook: (name: string) => void;
  clearNotebookRequest: () => void;
  launchNodeInAgentStudio: (req: Omit<AgentLaunchRequest, 'id'>) => void;
  clearAgentLaunchRequest: () => void;
}

export const useUi = create<UiStore>((set) => ({
  openNodeId: null,
  openInEdit: false,
  captureOpen: false,
  capturePrefill: '',
  newNodeOpen: false,
  newNodeType: 'task',
  settingsOpen: false,
  assistantOpen: false,
  assistantTab: 'chat',
  notebookRequest: null,
  agentLaunchRequest: null,

  openNode: (id, opts) => {
    set({ openNodeId: id, openInEdit: opts?.edit ?? false });
  },
  closeNode: () => {
    set({ openNodeId: null, openInEdit: false });
  },
  openCapture: (prefill = '') => {
    set({ captureOpen: true, capturePrefill: prefill });
  },
  closeCapture: () => {
    set({ captureOpen: false, capturePrefill: '' });
  },
  openNewNode: (type = 'task') => {
    set({ newNodeOpen: true, newNodeType: type });
  },
  closeNewNode: () => {
    set({ newNodeOpen: false });
  },
  openSettings: () => {
    set({ settingsOpen: true });
  },
  closeSettings: () => {
    set({ settingsOpen: false });
  },
  openAssistant: () => {
    set({ assistantOpen: true });
  },
  closeAssistant: () => {
    set({ assistantOpen: false });
  },
  toggleAssistant: () => {
    set((state) => ({ assistantOpen: !state.assistantOpen }));
  },
  setAssistantTab: (assistantTab) => {
    set({ assistantTab });
  },
  openNotebook: (name) => {
    set((state) => ({
      assistantOpen: true,
      assistantTab: 'notes',
      notebookRequest: { id: (state.notebookRequest?.id ?? 0) + 1, name },
    }));
  },
  clearNotebookRequest: () => {
    set({ notebookRequest: null });
  },
  launchNodeInAgentStudio: (req) => {
    set((state) => ({
      openNodeId: null,
      openInEdit: false,
      agentLaunchRequest: { ...req, id: (state.agentLaunchRequest?.id ?? 0) + 1 },
    }));
  },
  clearAgentLaunchRequest: () => {
    set({ agentLaunchRequest: null });
  },
}));

/** Callable from anywhere, including a keydown handler outside React. */
export const openNode = (id: string, opts?: { edit?: boolean }): void => {
  useUi.getState().openNode(id, opts);
};
export const openCapture = (prefill?: string): void => {
  useUi.getState().openCapture(prefill);
};
export const openNewNode = (type?: NodeType): void => {
  useUi.getState().openNewNode(type);
};
export const openSettings = (): void => {
  useUi.getState().openSettings();
};
export const openAssistant = (): void => {
  useUi.getState().openAssistant();
};
export const toggleAssistant = (): void => {
  useUi.getState().toggleAssistant();
};
export const openNotebook = (name: string): void => {
  useUi.getState().openNotebook(name);
};
