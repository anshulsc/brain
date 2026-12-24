export interface OrbBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OrbSize = 'collapsed' | 'compact' | 'expanded';

export const HANDS_FREE_STATUSES = [
  'idle',
  'connecting',
  'listening',
  'thinking',
  'acting',
  'speaking',
  'approval',
  'error',
] as const;

export type HandsFreeStatus = (typeof HANDS_FREE_STATUSES)[number];

export interface HandsFreeApproval {
  callId: string;
  verb: string;
  title: string;
  rows: [string, string][];
  preview: string | null;
  voice?: boolean;
}

export interface HandsFreeComputerState {
  active: boolean;
  status: 'acting' | 'approval';
  caption: string;
  detail: string;
  approval: HandsFreeApproval | null;
}

export interface HandsFreeState {
  active: boolean;
  status: HandsFreeStatus;
  level: number;
  caption: string;
  detail: string;
  /** The owner's words as they are transcribed, and Brain's reply as it is spoken. */
  heard: string;
  reply: string;
  error: string | null;
  approvals: HandsFreeApproval[];
}

export type HandsFreeCommand =
  | { kind: 'start' | 'stop' | 'dismiss' | 'open-app' | 'open-chat' | 'chat-mode' }
  | { kind: 'decide'; callId: string; approve: boolean };

export interface HandsFreeBridge {
  snapshot: () => Promise<HandsFreeState>;
  bounds: () => Promise<OrbBounds | null>;
  summon: () => Promise<void>;
  orbMode: () => Promise<void>;
  ready: () => Promise<void>;
  command: (command: HandsFreeCommand) => Promise<void>;
  publish: (state: HandsFreeState) => Promise<void>;
  /** Microphone level, 0–1. Its own channel: it changes per audio frame and must not drag the whole state along. */
  level: (level: number) => Promise<void>;
  resize: (size: 'collapsed' | 'compact' | 'expanded') => Promise<void>;
  drag: (phase: 'start' | 'move' | 'end', x: number, y: number) => Promise<void>;
  onCommand: (listener: (command: HandsFreeCommand) => void) => () => void;
  onState: (listener: (state: HandsFreeState) => void) => () => void;
  onLevel: (listener: (level: number) => void) => () => void;
}

export const HANDS_FREE_CHANNELS = {
  snapshot: 'brain:handsfree:snapshot',
  bounds: 'brain:handsfree:bounds',
  summon: 'brain:handsfree:summon',
  orbMode: 'brain:handsfree:orb-mode',
  ready: 'brain:handsfree:ready',
  command: 'brain:handsfree:command',
  publish: 'brain:handsfree:publish',
  level: 'brain:handsfree:level',
  resize: 'brain:handsfree:resize',
  drag: 'brain:handsfree:drag',
  commandEvent: 'brain:handsfree:command-event',
  stateEvent: 'brain:handsfree:state-event',
  levelEvent: 'brain:handsfree:level-event',
} as const;

export const HANDS_FREE_IDLE: HandsFreeState = {
  active: false,
  status: 'idle',
  level: 0,
  caption: 'Talk to Brain',
  detail: 'Tap the orb or press ⌃⌥J',
  heard: '',
  reply: '',
  error: null,
  approvals: [],
};

const shortText = (value: unknown, limit = 100_000): value is string =>
  typeof value === 'string' && value.length <= limit;

export function isHandsFreeState(value: unknown): value is HandsFreeState {
  if (typeof value !== 'object' || value === null) return false;
  const state = value as Record<string, unknown>;
  return (
    typeof state.active === 'boolean' &&
    HANDS_FREE_STATUSES.some((status) => status === state.status) &&
    typeof state.level === 'number' &&
    Number.isFinite(state.level) &&
    state.level >= 0 &&
    state.level <= 1 &&
    shortText(state.caption, 500) &&
    shortText(state.detail, 20_000) &&
    shortText(state.heard, 20_000) &&
    shortText(state.reply, 20_000) &&
    (state.error === null || shortText(state.error, 2_000)) &&
    Array.isArray(state.approvals) &&
    state.approvals.length <= 100 &&
    state.approvals.every((approval) => {
      if (typeof approval !== 'object' || approval === null) return false;
      const item = approval as Record<string, unknown>;
      return (
        shortText(item.callId, 128) &&
        shortText(item.verb, 200) &&
        shortText(item.title, 10_000) &&
        (item.voice === undefined || typeof item.voice === 'boolean') &&
        (item.preview === null || (shortText(item.preview, 6_000_000) && item.preview.startsWith('data:image/png;base64,'))) &&
        Array.isArray(item.rows) &&
        item.rows.length <= 100 &&
        item.rows.every(
          (row) =>
            Array.isArray(row) &&
            row.length === 2 &&
            shortText(row[0], 200) &&
            shortText(row[1], 20_000),
        )
      );
    })
  );
}

export const isHandsFreeLevel = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

export function mergeHandsFreeState(renderer: HandsFreeState, computer: HandsFreeComputerState | null): HandsFreeState {
  if (!computer?.active) return renderer;
  return {
    ...renderer,
    active: true,
    status: computer.status,
    caption: computer.caption,
    detail: computer.detail,
    approvals: computer.approval ? [...renderer.approvals, computer.approval] : renderer.approvals,
  };
}

export function isHandsFreeCommand(value: unknown): value is HandsFreeCommand {
  if (typeof value !== 'object' || value === null) return false;
  const command = value as Record<string, unknown>;
  if (['start', 'stop', 'dismiss', 'open-app', 'open-chat', 'chat-mode'].some((kind) => kind === command.kind)) return true;
  return (
    command.kind === 'decide' &&
    typeof command.callId === 'string' &&
    command.callId.length > 0 &&
    command.callId.length <= 128 &&
    typeof command.approve === 'boolean'
  );
}
