import { randomUUID } from 'node:crypto';
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { askComputer } from '../ai/ipc/index.js';
import { AI_CHANNELS } from '../../../shared/ipc/ai.js';
import { RENDERER_ORIGIN } from '../../main/security.js';
import { registerComputerHandlers, setComputerState, showHandsFree } from '../handsfree/ipc.js';
import { captureScreen, computerPermissions, computerPreview, executeComputerAction, requireComputerPermissions, resetComputerBaselines, setupComputer, stopComputerDaemon } from './macos.js';
import { runComputerTask } from './runner.js';
import { ComputerCancelled, type ComputerAction, type ComputerUiState } from './types.js';

interface Pending {
  id: string;
  resolve: (approved: boolean) => void;
}

interface Active {
  abort: AbortController;
  pending: Pending | null;
}

let active: Active | null = null;
/** Tasks run one at a time, in the order asked: the Mac has a single pointer and one keyboard focus. */
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;
/** Bumped by every stop, so tasks still waiting their turn know they were cancelled too. */
let epoch = 0;
const MAX_WAITING = 5;

function emit(activeTask: Active, state: ComputerUiState): void {
  if (active !== activeTask) return;
  setComputerState(waiting > 0 && !state.approval ? { ...state, caption: `${state.caption} · ${String(waiting)} more queued` } : state);
}

function approval(action: ComputerAction, preview: string | null): ComputerUiState {
  const id = `computer:${randomUUID()}`;
  const current = active;
  if (!current) throw new ComputerCancelled();
  const rows: [string, string][] = [
    ['action', action.kind.replace('_', ' ')],
    ['expected', action.expected],
    ['risk', action.risk],
  ];
  if (action.kind === 'type' || action.kind === 'type_element') rows.push(['text', action.text]);
  if (action.kind === 'set_value') rows.push(['value', action.value]);
  if ('restoreWindow' in action && action.restoreWindow) rows.push(['delivery', 'foreground (brings app forward)']);
  const approvalState: ComputerUiState = {
    active: true,
    status: 'approval',
    caption: 'Computer action needs approval',
    detail: 'The visual task is paused. Approve performs this exact action once; nothing else is approved.',
    approval: {
      callId: id,
      verb: 'Computer action',
      title: action.summary,
      rows,
      preview,
    },
  };
  return approvalState;
}

function decide(callId: string, approve: boolean): boolean {
  const current = active;
  const pending = current?.pending;
  if (!current || !pending || pending.id !== callId) return false;
  current.pending = null;
  setComputerState({ active: true, status: 'acting', caption: approve ? 'Performing the approved action' : 'Skipping the action', detail: 'Checking what is on screen next.', approval: null });
  pending.resolve(approve);
  return true;
}

/** Stops the running task and everything queued behind it. */
export function cancelComputerTask(): void {
  epoch += 1;
  stopActive();
}

function stopActive(): void {
  const current = active;
  if (!current) return;
  current.abort.abort(new ComputerCancelled());
  const pending = current.pending;
  current.pending = null;
  pending?.resolve(false);
  setComputerState(null);
}

export interface ComputerTaskResult {
  text: string;
  note: string;
  isError?: boolean;
}

export function startComputerTask(goal: string): Promise<ComputerTaskResult> {
  if (waiting >= MAX_WAITING) {
    return Promise.resolve({ text: `${String(MAX_WAITING)} computer tasks are already waiting. Ask again when some have finished.`, note: 'Computer use queue is full', isError: true });
  }
  const asked = epoch;
  waiting += 1;
  const run = queue.then(() => {
    waiting -= 1;
    if (asked !== epoch) return { text: new ComputerCancelled().message, note: 'Computer task stopped', isError: true };
    return runTask(goal);
  });
  queue = run;
  return run;
}

async function runTask(goal: string): Promise<ComputerTaskResult> {
  const current: Active = { abort: new AbortController(), pending: null };
  active = current;
  const timeout = setTimeout(stopActive, 5 * 60_000);
  timeout.unref();
  resetComputerBaselines();
  try {
    await showHandsFree();
    await requireComputerPermissions();
    const text = await runComputerTask(goal, current.abort.signal, {
      ask: askComputer,
      capture: captureScreen,
      execute: executeComputerAction,
      preview: computerPreview,
      emit: (state) => { emit(current, state); },
      approve: (action, preview) => new Promise<boolean>((resolve) => {
        current.pending = null;
        const state = approval(action, preview);
        const id = state.approval?.callId;
        if (!id) {
          resolve(false);
          return;
        }
        current.pending = { id, resolve };
        emit(current, state);
      }),
    });
    return { text, note: `Computer task finished: ${text.slice(0, 160)}` };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const cancelled = error instanceof ComputerCancelled || current.abort.signal.aborted;
    return { text: reason, note: cancelled ? 'Computer task stopped' : `Computer task failed: ${reason}`, isError: true };
  } finally {
    clearTimeout(timeout);
    current.pending = null;
    if (active === current) active = null;
    setComputerState(null);
  }
}

function fromApp(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  const development = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  return url.startsWith(`${RENDERER_ORIGIN}/`) || (development !== undefined && url.startsWith(new URL(development).origin));
}

export function installComputer(): void {
  app.on('will-quit', () => {
    cancelComputerTask();
    stopComputerDaemon();
  });
  registerComputerHandlers(cancelComputerTask, decide);
  ipcMain.handle(AI_CHANNELS.computerTask, (event, goal: unknown) => {
    if (!fromApp(event) || typeof goal !== 'string' || goal.trim().length === 0 || goal.length > 4000) throw new Error('Bad computer task.');
    return startComputerTask(goal.trim());
  });
  ipcMain.handle(AI_CHANNELS.computerCancel, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    cancelComputerTask();
  });
  ipcMain.handle(AI_CHANNELS.computerPermissions, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return computerPermissions();
  });
  ipcMain.handle(AI_CHANNELS.computerSetup, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return setupComputer();
  });
}
