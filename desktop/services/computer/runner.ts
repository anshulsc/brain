import type { AiChatResponse } from '../../../shared/ipc/ai.js';
import { needsComputerApproval, parseComputerAction } from './policy.js';
import { ComputerCancelled, type ComputerAction, type ComputerUiState, type ScreenCapture } from './types.js';

export interface ComputerDeps {
  ask: (history: unknown[], signal: AbortSignal) => Promise<AiChatResponse>;
  capture: () => Promise<ScreenCapture>;
  execute: (action: ComputerAction, screen: ScreenCapture) => Promise<string>;
  preview: (screen: ScreenCapture, action: ComputerAction) => string | null;
  approve: (action: ComputerAction, preview: string | null) => Promise<boolean>;
  emit: (state: ComputerUiState) => void;
}

export const MAX_COMPUTER_STEPS = 24;

const BACKGROUND_AX_ACTIONS = new Set<ComputerAction['kind']>([
  'list_apps', 'list_windows', 'get_app_state', 'wait_for',
  'click_element', 'set_value', 'type_element', 'secondary_action',
]);

function check(signal: AbortSignal): void {
  if (signal.aborted) throw new ComputerCancelled();
}

function image(screen: ScreenCapture): Record<string, unknown> {
  return { inlineData: { mimeType: screen.mimeType, data: screen.imageBase64 } };
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new ComputerCancelled());
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ComputerCancelled());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runComputerTask(goal: string, signal: AbortSignal, deps: ComputerDeps): Promise<string> {
  check(signal);
  let screen = await deps.capture();
  const notes: string[] = [];

  for (let step = 0; step < MAX_COMPUTER_STEPS; step += 1) {
    check(signal);
    deps.emit({ active: true, status: 'acting', caption: 'Looking at the screen', detail: goal, approval: null });
    const recent = notes.slice(-6).map((note, index) => `${String(index + 1)}. ${note}`).join('\n');
    const history: unknown[] = [{
      role: 'user',
      parts: [
        { text: `Owner's task: ${goal}\n${recent ? `Recent action results:\n${recent}\n` : ''}Frontmost app: ${screen.front.name}. Latest screenshot: ${screen.label}. Choose the next single action.` },
        image(screen),
      ],
    }];
    const reply = await deps.ask(history, signal);
    check(signal);
    if (reply.stop !== 'tools') {
      if (reply.stop === 'refusal') throw new Error('The model declined this computer task.');
      if (reply.stop === 'limit') throw new Error('The computer task hit the model’s length limit.');
      if (reply.text.trim()) return reply.text.trim();
      throw new Error('The model returned no computer action.');
    }
    const call = reply.calls[0];
    if (!call) throw new Error('The model returned an empty computer action.');

    let action: ComputerAction;
    try {
      action = parseComputerAction(call);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      notes.push(`Rejected action: ${reason}`);
      continue;
    }

    if (action.kind === 'finish') return action.text;
    let result = 'Observed the current screen.';
    if (action.kind !== 'observe') {
      check(signal);
      const approved = !needsComputerApproval(action) || await deps.approve(action, deps.preview(screen, action));
      check(signal);
      if (!approved) {
        notes.push(`Declined: ${action.summary}. Do not retry it; finish or explain what is blocked.`);
        continue;
      }
      deps.emit({ active: true, status: 'acting', caption: action.summary, detail: action.expected, approval: null });
      if (action.kind === 'wait') {
        await wait(action.milliseconds, signal);
      } else {
        try {
          result = await deps.execute(action, screen);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          notes.push(`${action.summary} → Error: ${reason}`);
          continue;
        }
      }
      check(signal);
    }
    // Pure background AX reads/actions already return a fresh AX snapshot; avoid unnecessary full-screen captures.
    if (!BACKGROUND_AX_ACTIONS.has(action.kind)) {
      screen = await deps.capture();
    }
    notes.push(`${action.summary} → ${result}`);
  }
  throw new Error(`Stopped after ${String(MAX_COMPUTER_STEPS)} computer actions without a finished result.`);
}
