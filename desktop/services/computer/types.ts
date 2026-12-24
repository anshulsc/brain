import type { HandsFreeApproval } from '../../../shared/ipc/handsfree.js';

export type ComputerRisk = 'read' | 'navigation' | 'consequential';

/**
 * Supports both semantic accessibility-first background actions (adapted from Orca)
 * and normalized 0-1000 screenshot coordinate fallbacks.
 */
export type ComputerAction =
  | { kind: 'observe'; summary: string; expected: string; risk: ComputerRisk }
  | { kind: 'list_apps'; summary: string; expected: string; risk: ComputerRisk }
  | { kind: 'list_windows'; summary: string; expected: string; risk: ComputerRisk; app: ComputerApp }
  | {
      kind: 'get_app_state';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      windowId?: number;
      windowIndex?: number;
      query?: string;
      elementIndex?: number;
      fullTree?: boolean;
    }
  | {
      kind: 'wait_for';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      windowId?: number;
      text?: string;
      enabled?: string;
      windowTitle?: string;
      timeoutMs: number;
    }
  | {
      kind: 'click_element';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      windowId?: number;
      elementIndex: number;
      mouseButton?: 'left' | 'right' | 'middle';
      restoreWindow?: boolean;
    }
  | {
      kind: 'set_value';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      windowId?: number;
      elementIndex: number;
      value: string;
    }
  | {
      kind: 'type_element';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      windowId?: number;
      elementIndex: number;
      text: string;
    }
  | {
      kind: 'secondary_action';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      windowId?: number;
      elementIndex: number;
      secondaryAction: string;
    }
  | {
      kind: 'move' | 'click' | 'double_click' | 'right_click' | 'triple_click';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      x: number;
      y: number;
      app?: ComputerApp;
      restoreWindow?: boolean;
    }
  | {
      kind: 'drag';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      x: number;
      y: number;
      toX: number;
      toY: number;
      app?: ComputerApp;
      restoreWindow?: boolean;
    }
  | {
      kind: 'hotkey';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      shortcut: ComputerShortcut;
      app?: ComputerApp;
    }
  | {
      kind: 'scroll';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      dx: number;
      dy: number;
      at: { x: number; y: number } | null;
      app?: ComputerApp;
    }
  | { kind: 'type'; summary: string; expected: string; risk: ComputerRisk; text: string; app?: ComputerApp }
  | {
      kind: 'key';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      key: 'enter' | 'tab' | 'escape' | 'delete' | 'space' | 'up' | 'down' | 'left' | 'right';
      app?: ComputerApp;
    }
  | { kind: 'open_url'; summary: string; expected: string; risk: ComputerRisk; url: string }
  | {
      kind: 'launch_app';
      summary: string;
      expected: string;
      risk: ComputerRisk;
      app: ComputerApp;
      activate?: boolean;
    }
  | { kind: 'wait'; summary: string; expected: string; risk: ComputerRisk; milliseconds: number }
  | { kind: 'finish'; summary: string; expected: string; risk: ComputerRisk; text: string };

export type ComputerShortcut =
  | 'copy'
  | 'paste'
  | 'cut'
  | 'select_all'
  | 'undo'
  | 'redo'
  | 'save'
  | 'close'
  | 'new_tab'
  | 'find'
  | 'next_tab'
  | 'previous_tab'
  | 'back'
  | 'forward'
  | 'refresh';

export type ComputerApp =
  | 'safari'
  | 'chrome'
  | 'firefox'
  | 'notes'
  | 'textedit'
  | 'finder'
  | 'vscode'
  | 'preview'
  | 'photos'
  | 'calendar'
  | 'mail'
  | 'messages'
  | 'slack'
  | 'discord'
  | 'notion'
  | 'figma'
  | 'spotify'
  | 'settings';

export interface ScreenCapture {
  /** JPEG: a full-screen PNG is several megabytes per step, and each step is an upload. */
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  bounds: { x: number; y: number; width: number; height: number };
  label: string;
  /** The app that had keyboard focus when this was taken — input is meant for it. */
  front: { name: string; bundleId: string };
  /** Optional accessibility tree text from the background helper when available. */
  treeText?: string;
}

export interface ComputerUiState {
  active: boolean;
  status: 'acting' | 'approval';
  caption: string;
  detail: string;
  approval: HandsFreeApproval | null;
}

export class ComputerCancelled extends Error {
  constructor() {
    super('Computer use stopped by the owner.');
    this.name = 'ComputerCancelled';
  }
}
