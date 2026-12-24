import { describe, expect, it } from 'vitest';
import type { AiChatResponse, AiToolCall } from '../../../shared/ipc/ai.js';
import { COMPUTER_STEP } from './gemini.js';
import { runComputerTask, type ComputerDeps } from './runner.js';
import { ComputerCancelled, type ComputerAction } from './types.js';

const capture = { imageBase64: 'cG5n', mimeType: 'image/png' as const, width: 800, height: 600, bounds: { x: 0, y: 0, width: 1440, height: 900 }, label: 'Test display', front: { name: 'Safari', bundleId: 'com.apple.Safari' } };
const base = { summary: 'Do one thing', expected: 'The screen changes', risk: 'navigation' };

function reply(input?: Record<string, unknown>, text = ''): AiChatResponse {
  const calls: AiToolCall[] = input ? [{ id: 'call-1', name: COMPUTER_STEP, input }] : [];
  return { history: [], text, calls, stop: calls.length > 0 ? 'tools' : 'end' };
}

function harness(responses: AiChatResponse[]) {
  const requests: unknown[][] = [];
  const executed: ComputerAction[] = [];
  const approvals: ComputerAction[] = [];
  const deps: ComputerDeps = {
    ask: (history) => {
      requests.push(history);
      const next = responses.shift();
      if (!next) throw new Error('No fake response left');
      return Promise.resolve(next);
    },
    capture: () => Promise.resolve(capture),
    execute: (action) => {
      executed.push(action);
      return Promise.resolve('Confirmed on the test screen');
    },
    preview: () => 'data:image/png;base64,cG5n',
    approve: (action) => {
      approvals.push(action);
      return Promise.resolve(true);
    },
    emit: () => undefined,
  };
  return { deps, requests, executed, approvals };
}

describe('computer runner', () => {
  it('observes after each navigation action and finishes factually', async () => {
    const { deps, requests, executed, approvals } = harness([
      reply({ action: 'click', x: 100, y: 100, ...base }),
      reply(undefined, 'Opened the requested page.'),
    ]);
    await expect(runComputerTask('Open the page', new AbortController().signal, deps)).resolves.toBe('Opened the requested page.');
    expect(executed).toHaveLength(1);
    expect(approvals).toHaveLength(0);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).toContain('Confirmed on the test screen');
    expect(JSON.stringify(requests[1]).match(/inlineData/g)).toHaveLength(1);
  });

  it('does not execute a declined consequential action', async () => {
    const { deps, executed } = harness([
      reply({ action: 'click', x: 100, y: 100, summary: 'Send the message', expected: 'Message sends', risk: 'consequential' }),
      reply({ action: 'finish', text: 'Stopped before sending.', ...base }),
    ]);
    deps.approve = () => Promise.resolve(false);
    await expect(runComputerTask('Send it', new AbortController().signal, deps)).resolves.toBe('Stopped before sending.');
    expect(executed).toHaveLength(0);
  });

  it('cancels while waiting for a consequential decision', async () => {
    const { deps, executed } = harness([
      reply({ action: 'type', text: 'Draft text', summary: 'Type a draft', expected: 'Draft appears', risk: 'navigation' }),
    ]);
    const controller = new AbortController();
    deps.approve = () => {
      controller.abort();
      return Promise.resolve(false);
    };
    await expect(runComputerTask('Write a draft', controller.signal, deps)).rejects.toBeInstanceOf(ComputerCancelled);
    expect(executed).toHaveLength(0);
  });

  it('feeds invalid coordinates back without native input', async () => {
    const { deps, executed, requests } = harness([
      reply({ action: 'click', x: 1200, y: 100, ...base }),
      reply({ action: 'finish', text: 'Could not find the target.', ...base }),
    ]);
    await expect(runComputerTask('Click the target', new AbortController().signal, deps)).resolves.toBe('Could not find the target.');
    expect(executed).toHaveLength(0);
    expect(JSON.stringify(requests[1])).toContain('between 0 and 1000');
  });

  it('names the frontmost app and acts on only the first of several proposals', async () => {
    const { deps, executed, requests } = harness([
      { history: [], text: '', stop: 'tools', calls: [
        { id: 'a', name: COMPUTER_STEP, input: { action: 'click', x: 100, y: 100, ...base } },
        { id: 'b', name: COMPUTER_STEP, input: { action: 'click', x: 500, y: 500, ...base } },
      ] },
      reply({ action: 'finish', text: 'Done.', ...base }),
    ]);
    await expect(runComputerTask('Click once', new AbortController().signal, deps)).resolves.toBe('Done.');
    expect(executed).toMatchObject([{ kind: 'click', x: 100, y: 100 }]);
    expect(JSON.stringify(requests[0])).toContain('Frontmost app: Safari');
  });
});
