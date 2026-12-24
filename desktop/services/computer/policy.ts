import { safeExternalUrl } from '../../main/security.js';
import type { AiToolCall } from '../../../shared/ipc/ai.js';
import { COMPUTER_STEP } from './gemini.js';
import { GRID } from './geometry.js';
import type { ComputerAction, ComputerApp, ComputerRisk, ComputerShortcut } from './types.js';

const RISKS: readonly ComputerRisk[] = ['read', 'navigation', 'consequential'];
const APPS: readonly ComputerApp[] = [
  'safari', 'chrome', 'firefox', 'notes', 'textedit', 'finder', 'vscode',
  'preview', 'photos', 'calendar', 'mail', 'messages', 'slack', 'discord',
  'notion', 'figma', 'spotify', 'settings',
];
const SHORTCUTS: readonly ComputerShortcut[] = [
  'copy', 'paste', 'cut', 'select_all', 'undo', 'redo', 'save', 'close',
  'new_tab', 'find', 'next_tab', 'previous_tab', 'back', 'forward', 'refresh',
];
const BLOCKED_SYSTEM_SHORTCUTS = new Set(['quit', 'cmd+q', 'force_quit', 'logout', 'lock_screen', 'alt+f4']);
const KEYS = ['enter', 'tab', 'escape', 'delete', 'space', 'up', 'down', 'left', 'right'] as const;
const MOUSE_BUTTONS = ['left', 'right', 'middle'] as const;

function text(value: unknown, limit: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit ? value.trim() : null;
}

function grid(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= GRID ? value : null;
}

function positiveInt(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

function optionalApp(value: unknown): ComputerApp | undefined {
  if (value === undefined) return undefined;
  const match = APPS.find((candidate) => candidate === value);
  if (!match) throw new Error('That application is not on the computer-use allowlist.');
  return match;
}

function requiredApp(value: unknown): ComputerApp {
  const match = APPS.find((candidate) => candidate === value);
  if (!match) throw new Error('That application is not on the computer-use allowlist.');
  return match;
}

function optionalWindowId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function parseComputerAction(call: AiToolCall): ComputerAction {
  if (call.name !== COMPUTER_STEP) throw new Error('The computer controller used an unknown tool.');
  const input = call.input;
  const kind = text(input.action, 30);
  const summary = text(input.summary, 300);
  const expected = text(input.expected, 500);
  const risk = RISKS.find((candidate) => candidate === input.risk);
  if (!kind || !summary || !expected || !risk) {
    throw new Error('The computer action is missing its summary, expected result, or risk.');
  }
  const base = { summary, expected, risk };
  const restoreWindow = input.restore_window === true;
  const position = (): { x: number; y: number } => {
    const x = grid(input.x);
    const y = grid(input.y);
    if (x === null || y === null) {
      throw new Error('This action needs x and y between 0 and 1000, as fractions of the screenshot.');
    }
    return { x, y };
  };

  switch (kind) {
    case 'observe':
    case 'list_apps':
      return { kind, ...base };
    case 'list_windows':
      return { kind, ...base, app: requiredApp(input.app) };
    case 'get_app_state': {
      const app = requiredApp(input.app);
      const windowId = optionalWindowId(input.window_id);
      const windowIndex = typeof input.window_index === 'number' && Number.isInteger(input.window_index) && input.window_index >= 0 ? input.window_index : undefined;
      const query = text(input.query, 200) ?? undefined;
      const elementIndex = positiveInt(input.element_index, 100_000) ?? undefined;
      const fullTree = input.full_tree === true ? true : undefined;
      return {
        kind, ...base, app,
        ...(windowId !== undefined ? { windowId } : {}),
        ...(windowIndex !== undefined ? { windowIndex } : {}),
        ...(query !== undefined ? { query } : {}),
        ...(elementIndex !== undefined ? { elementIndex } : {}),
        ...(fullTree !== undefined ? { fullTree } : {}),
      };
    }
    case 'wait_for': {
      const app = requiredApp(input.app);
      const windowId = optionalWindowId(input.window_id);
      const waitText = text(input.text, 200) ?? undefined;
      const enabled = text(input.enabled, 200) ?? undefined;
      const windowTitle = text(input.window_title, 200) ?? undefined;
      if (!waitText && !enabled && !windowTitle) {
        throw new Error('wait_for needs text, enabled, or window_title.');
      }
      const rawTimeout = typeof input.milliseconds === 'number' && Number.isFinite(input.milliseconds)
        ? Math.round(input.milliseconds)
        : 10_000;
      const timeoutMs = Math.max(200, Math.min(30_000, rawTimeout));
      return {
        kind, ...base, app, timeoutMs,
        ...(windowId !== undefined ? { windowId } : {}),
        ...(waitText !== undefined ? { text: waitText } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
        ...(windowTitle !== undefined ? { windowTitle } : {}),
      };
    }
    case 'click_element': {
      const app = requiredApp(input.app);
      const elementIndex = positiveInt(input.element_index, 100_000);
      if (elementIndex === null) throw new Error('click_element needs a positive element_index.');
      const windowId = optionalWindowId(input.window_id);
      const mouseButton = MOUSE_BUTTONS.find((candidate) => candidate === input.mouse_button);
      return {
        kind, ...base, app, elementIndex,
        ...(windowId !== undefined ? { windowId } : {}),
        ...(mouseButton !== undefined ? { mouseButton } : {}),
        ...(restoreWindow ? { restoreWindow: true } : {}),
      };
    }
    case 'set_value': {
      const app = requiredApp(input.app);
      const elementIndex = positiveInt(input.element_index, 100_000);
      if (elementIndex === null) throw new Error('set_value needs a positive element_index.');
      const value = typeof input.text === 'string' && input.text.length <= 4000 ? input.text : null;
      if (value === null) throw new Error('set_value needs text up to 4,000 characters.');
      const windowId = optionalWindowId(input.window_id);
      return {
        kind, ...base, app, elementIndex, value,
        ...(windowId !== undefined ? { windowId } : {}),
      };
    }
    case 'type_element': {
      const app = requiredApp(input.app);
      const elementIndex = positiveInt(input.element_index, 100_000);
      if (elementIndex === null) throw new Error('type_element needs a positive element_index.');
      const value = text(input.text, 2000);
      if (!value) throw new Error('type_element needs text, up to 2,000 characters.');
      const windowId = optionalWindowId(input.window_id);
      return {
        kind, ...base, app, elementIndex, text: value,
        ...(windowId !== undefined ? { windowId } : {}),
      };
    }
    case 'secondary_action': {
      const app = requiredApp(input.app);
      const elementIndex = positiveInt(input.element_index, 100_000);
      const secondaryAction = text(input.secondary_action, 120);
      if (elementIndex === null || !secondaryAction) {
        throw new Error('secondary_action needs element_index and secondary_action.');
      }
      const windowId = optionalWindowId(input.window_id);
      return {
        kind, ...base, app, elementIndex, secondaryAction,
        ...(windowId !== undefined ? { windowId } : {}),
      };
    }
    case 'move':
    case 'click':
    case 'double_click':
    case 'right_click':
    case 'triple_click': {
      const app = optionalApp(input.app);
      return {
        kind, ...base, ...position(),
        ...(app !== undefined ? { app } : {}),
        ...(restoreWindow ? { restoreWindow: true } : {}),
      };
    }
    case 'drag': {
      const start = position();
      const toX = grid(input.to_x);
      const toY = grid(input.to_y);
      if (toX === null || toY === null) throw new Error('A drag needs to_x and to_y between 0 and 1000.');
      const app = optionalApp(input.app);
      return {
        kind, ...base, ...start, toX, toY,
        ...(app !== undefined ? { app } : {}),
        ...(restoreWindow ? { restoreWindow: true } : {}),
      };
    }
    case 'hotkey': {
      const rawShortcut = typeof input.shortcut === 'string' ? input.shortcut.toLowerCase() : '';
      if (BLOCKED_SYSTEM_SHORTCUTS.has(rawShortcut)) {
        throw new Error(`system_shortcut_blocked: ${rawShortcut} is blocked for safety.`);
      }
      const shortcut = SHORTCUTS.find((candidate) => candidate === input.shortcut);
      if (!shortcut) throw new Error('That keyboard shortcut is not supported.');
      const app = optionalApp(input.app);
      return { kind, ...base, shortcut, ...(app !== undefined ? { app } : {}) };
    }
    case 'scroll': {
      const dx = typeof input.dx === 'number' && Number.isFinite(input.dx) ? Math.max(-2000, Math.min(2000, Math.round(input.dx))) : 0;
      const dy = typeof input.dy === 'number' && Number.isFinite(input.dy) ? Math.max(-2000, Math.min(2000, Math.round(input.dy))) : 0;
      if (dx === 0 && dy === 0) throw new Error('A scroll needs a horizontal or vertical distance.');
      const app = optionalApp(input.app);
      return {
        kind, ...base, dx, dy,
        at: input.x === undefined && input.y === undefined ? null : position(),
        ...(app !== undefined ? { app } : {}),
      };
    }
    case 'type': {
      const value = text(input.text, 2000);
      if (!value) throw new Error('Typing needs text, up to 2,000 characters.');
      const app = optionalApp(input.app);
      return { kind, ...base, text: value, ...(app !== undefined ? { app } : {}) };
    }
    case 'key': {
      const key = KEYS.find((candidate) => candidate === input.key);
      if (!key) throw new Error('That key is not supported.');
      const app = optionalApp(input.app);
      return { kind, ...base, key, ...(app !== undefined ? { app } : {}) };
    }
    case 'open_url': {
      const value = text(input.url, 2000);
      const url = value ? safeExternalUrl(value) : null;
      if (!url) throw new Error('Only HTTP and HTTPS addresses can be opened.');
      return { kind, ...base, url };
    }
    case 'launch_app': {
      const app = requiredApp(input.app);
      const activate = input.activate === true ? true : undefined;
      return { kind, ...base, app, ...(activate !== undefined ? { activate } : {}) };
    }
    case 'wait': {
      if (typeof input.milliseconds !== 'number' || !Number.isFinite(input.milliseconds)) {
        throw new Error('A wait needs milliseconds.');
      }
      return { kind, ...base, milliseconds: Math.max(100, Math.min(5000, Math.round(input.milliseconds))) };
    }
    case 'finish': {
      const value = text(input.text, 4000) ?? summary;
      return { kind, ...base, text: value };
    }
    default:
      throw new Error(`Unsupported computer action: ${kind}.`);
  }
}

export function needsComputerApproval(action: ComputerAction): boolean {
  if (action.kind === 'finish' || action.kind === 'observe' || action.kind === 'list_apps' || action.kind === 'list_windows' || action.kind === 'get_app_state' || action.kind === 'wait_for') {
    return false;
  }
  if ('restoreWindow' in action && action.restoreWindow) return true;
  if (action.kind === 'type' || action.kind === 'set_value' || action.kind === 'type_element' || action.kind === 'drag' || action.risk === 'consequential') {
    return true;
  }
  if (action.kind === 'hotkey') return ['paste', 'cut', 'undo', 'redo', 'save', 'close'].includes(action.shortcut);
  return action.kind === 'key' && ['enter', 'delete', 'space'].includes(action.key);
}
