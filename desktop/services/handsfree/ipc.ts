import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { RENDERER_ORIGIN } from '../../main/security.js';
import { createMainWindow, getMainWindow, revealMainWindow, sendDesktopCommand } from '../../main/window.js';
import { dragOrb, hideOrb, orbBounds, orbContents, orbIsVisible, resizeOrb, setOrbQuitting, showOrb } from './orbWindow.js';
import {
  HANDS_FREE_CHANNELS,
  HANDS_FREE_IDLE,
  isHandsFreeCommand,
  isHandsFreeLevel,
  isHandsFreeState,
  mergeHandsFreeState,
  type HandsFreeCommand,
  type HandsFreeComputerState,
} from '../../../shared/ipc/handsfree.js';

let rendererState = HANDS_FREE_IDLE;
let computerState: HandsFreeComputerState | null = null;
let state = HANDS_FREE_IDLE;
let mainReady = false;
let quitting = false;
let queued: HandsFreeCommand | null = null;
let cancelComputer = (): void => undefined;
let decideComputer: (callId: string, approve: boolean) => boolean = () => false;

function fromApp(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  const development = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  return url.startsWith(`${RENDERER_ORIGIN}/`) || (development !== undefined && url.startsWith(new URL(development).origin));
}

function fromOrb(event: IpcMainInvokeEvent): boolean {
  return fromApp(event) && event.sender === orbContents();
}

function fromMain(event: IpcMainInvokeEvent): boolean {
  return fromApp(event) && event.sender !== orbContents();
}

function broadcast(): void {
  const contents = orbContents();
  if (contents && !contents.isDestroyed()) contents.send(HANDS_FREE_CHANNELS.stateEvent, state);
}

function recompute(): void {
  state = mergeHandsFreeState(rendererState, computerState);
  broadcast();
}

export function setComputerState(next: HandsFreeComputerState | null): void {
  computerState = next;
  recompute();
}

export function registerComputerHandlers(cancel: () => void, decide: (callId: string, approve: boolean) => boolean): void {
  cancelComputer = cancel;
  decideComputer = decide;
}

async function sendCommand(command: HandsFreeCommand): Promise<void> {
  if (quitting) return;
  if (!mainReady) {
    if (command.kind !== 'stop') queued = command;
    return;
  }
  const existing = getMainWindow();
  const window =
    existing && !existing.isDestroyed()
      ? existing
      : command.kind === 'stop'
        ? null
        : await createMainWindow();
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(HANDS_FREE_CHANNELS.commandEvent, command);
}

export function showHandsFree(): Promise<void> {
  if (quitting) return Promise.resolve();
  return showOrb(() => {
    cancelComputer();
    if (!quitting) void sendCommand({ kind: 'stop' }).catch(() => undefined);
  });
}

export async function enterOrbMode(): Promise<void> {
  if (quitting) return;
  await showHandsFree();
  state = { ...HANDS_FREE_IDLE, active: true, status: 'connecting', caption: 'Waking up…', detail: 'Starting Gemini Live' };
  broadcast();
  await sendCommand({ kind: 'start' });
}

export async function toggleHandsFree(): Promise<void> {
  if (quitting) return;
  if (orbIsVisible()) {
    hideOrb();
    cancelComputer();
    await sendCommand({ kind: 'stop' });
    return;
  }
  await enterOrbMode();
}

export function installHandsFree(): void {
  app.on('before-quit', (event) => {
    if (event.defaultPrevented) return;
    quitting = true;
    queued = null;
    setOrbQuitting(true);
    cancelComputer();
    hideOrb();
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.snapshot, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return state;
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.bounds, (event) => {
    if (!fromOrb(event)) throw new Error('Not allowed.');
    return orbBounds();
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.summon, (event) => {
    if (!fromMain(event)) throw new Error('Not allowed.');
    return toggleHandsFree();
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.orbMode, (event) => {
    if (!fromMain(event)) throw new Error('Not allowed.');
    return enterOrbMode();
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.ready, async (event) => {
    if (!fromMain(event)) throw new Error('Not allowed.');
    mainReady = true;
    const command = queued;
    queued = null;
    if (command) await sendCommand(command);
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.command, async (event, value: unknown) => {
    if (!fromOrb(event) || !isHandsFreeCommand(value)) throw new Error('Not allowed.');
    if (value.kind === 'dismiss') {
      hideOrb();
      cancelComputer();
      await sendCommand({ kind: 'stop' });
      return;
    }
    if (value.kind === 'chat-mode') {
      hideOrb();
      cancelComputer();
      await sendCommand({ kind: 'stop' });
      await revealMainWindow();
      await sendDesktopCommand('assistant');
      return;
    }
    if (value.kind === 'open-app') {
      await revealMainWindow();
      return;
    }
    if (value.kind === 'open-chat') {
      await revealMainWindow();
      await sendDesktopCommand('assistant');
      return;
    }
    if (value.kind === 'start') {
      state = { ...HANDS_FREE_IDLE, active: true, status: 'connecting', caption: 'Waking up…', detail: 'Starting Gemini Live' };
      broadcast();
    }
    if (value.kind === 'decide' && value.callId.startsWith('computer:')) {
      if (!decideComputer(value.callId, value.approve)) throw new Error('That computer approval is no longer active.');
      return;
    }
    if (value.kind === 'stop') cancelComputer();
    await sendCommand(value);
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.publish, (event, value: unknown) => {
    if (!fromMain(event) || !isHandsFreeState(value)) throw new Error('Not allowed.');
    rendererState = value;
    recompute();
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.level, (event, value: unknown) => {
    if (!fromMain(event) || !isHandsFreeLevel(value)) throw new Error('Not allowed.');
    const contents = orbContents();
    if (contents && !contents.isDestroyed()) contents.send(HANDS_FREE_CHANNELS.levelEvent, value);
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.resize, (event, size: unknown) => {
    if (!fromOrb(event) || (size !== 'collapsed' && size !== 'compact' && size !== 'expanded')) throw new Error('Not allowed.');
    resizeOrb(size);
  });
  ipcMain.handle(HANDS_FREE_CHANNELS.drag, (event, phase: unknown, x: unknown, y: unknown) => {
    if (!fromOrb(event) || (phase !== 'start' && phase !== 'move' && phase !== 'end')) throw new Error('Not allowed.');
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) throw new Error('Bad drag coordinates.');
    dragOrb(phase, x, y);
  });
}
