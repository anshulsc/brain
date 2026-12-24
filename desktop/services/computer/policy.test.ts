import { describe, expect, it } from 'vitest';
import { COMPUTER_STEP } from './gemini.js';
import { capturePoint } from './geometry.js';
import { needsComputerApproval, parseComputerAction } from './policy.js';

const base = { summary: 'Do one thing', expected: 'The screen changes', risk: 'navigation' };
const call = (input: Record<string, unknown>) => ({ id: 'call-1', name: COMPUTER_STEP, input });

describe('computer action policy', () => {
  it('allows reversible navigation without approval', () => {
    const action = parseComputerAction(call({ action: 'click', x: 100, y: 200, ...base }));
    expect(action).toMatchObject({ kind: 'click', x: 100, y: 200 });
    expect(needsComputerApproval(action)).toBe(false);
  });

  it.each([
    { action: 'click', x: 1, y: 1, summary: 'Submit', expected: 'Sent', risk: 'consequential' },
    { action: 'type', text: 'Draft', summary: 'Type', expected: 'Draft', risk: 'navigation' },
    { action: 'key', key: 'enter', summary: 'Enter', expected: 'Submitted', risk: 'navigation' },
    { action: 'key', key: 'space', summary: 'Space', expected: 'Activated', risk: 'navigation' },
  ])('requires approval for $action with side-effect potential', (input) => {
    expect(needsComputerApproval(parseComputerAction(call(input)))).toBe(true);
  });

  it('supports right-click and text selection as navigation aids', () => {
    expect(parseComputerAction(call({ action: 'right_click', x: 5, y: 6, ...base }))).toMatchObject({ kind: 'right_click' });
    expect(needsComputerApproval(parseComputerAction(call({ action: 'triple_click', x: 5, y: 6, ...base })))).toBe(false);
  });

  it('validates both ends of drag-and-drop and always approves it', () => {
    const action = parseComputerAction(call({ action: 'drag', x: 20, y: 30, to_x: 200, to_y: 300, ...base }));
    expect(action).toMatchObject({ kind: 'drag', toX: 200, toY: 300 });
    expect(needsComputerApproval(action)).toBe(true);
    expect(() => parseComputerAction(call({ action: 'drag', x: 20, y: 30, to_x: 1001, to_y: 300, ...base }))).toThrow('to_x');
  });

  it('allows navigation shortcuts but approves content-changing shortcuts', () => {
    for (const shortcut of ['copy', 'select_all', 'find', 'new_tab', 'next_tab', 'back']) {
      expect(needsComputerApproval(parseComputerAction(call({ action: 'hotkey', shortcut, ...base })))).toBe(false);
    }
    for (const shortcut of ['paste', 'cut', 'undo', 'redo', 'save', 'close']) {
      expect(needsComputerApproval(parseComputerAction(call({ action: 'hotkey', shortcut, ...base })))).toBe(true);
    }
  });

  it('accepts only scoped URLs and allowlisted apps', () => {
    expect(parseComputerAction(call({ action: 'open_url', url: 'https://example.com', ...base }))).toMatchObject({ url: 'https://example.com/' });
    expect(parseComputerAction(call({ action: 'launch_app', app: 'safari', ...base }))).toMatchObject({ app: 'safari' });
    expect(parseComputerAction(call({ action: 'launch_app', app: 'preview', ...base }))).toMatchObject({ app: 'preview' });
    expect(() => parseComputerAction(call({ action: 'open_url', url: 'file:///etc/passwd', ...base }))).toThrow('HTTP and HTTPS');
    expect(() => parseComputerAction(call({ action: 'launch_app', app: 'terminal', ...base }))).toThrow('allowlist');
  });

  it('rejects coordinates off the 0–1000 grid', () => {
    expect(() => parseComputerAction(call({ action: 'click', x: 1001, y: 100, ...base }))).toThrow('between 0 and 1000');
    expect(() => parseComputerAction(call({ action: 'click', x: -1, y: 100, ...base }))).toThrow('between 0 and 1000');
  });

  it('scrolls under the pointer, or at a named point', () => {
    expect(parseComputerAction(call({ action: 'scroll', dy: 600, ...base }))).toMatchObject({ dy: 600, at: null });
    expect(parseComputerAction(call({ action: 'scroll', dy: 600, x: 500, y: 400, ...base }))).toMatchObject({ at: { x: 500, y: 400 } });
  });

  it('supports background AX actions and enforces approval on writes and foreground restore', () => {
    const read = parseComputerAction(call({ action: 'get_app_state', app: 'safari', query: 'Search', ...base, risk: 'read' }));
    expect(read).toMatchObject({ kind: 'get_app_state', app: 'safari', query: 'Search' });
    expect(needsComputerApproval(read)).toBe(false);

    const clickEl = parseComputerAction(call({ action: 'click_element', app: 'safari', element_index: 12, ...base }));
    expect(needsComputerApproval(clickEl)).toBe(false);

    const restoreClick = parseComputerAction(call({ action: 'click_element', app: 'safari', element_index: 12, restore_window: true, ...base }));
    expect(needsComputerApproval(restoreClick)).toBe(true);

    const setVal = parseComputerAction(call({ action: 'set_value', app: 'safari', element_index: 12, text: 'hello', ...base }));
    expect(needsComputerApproval(setVal)).toBe(true);

    const typeEl = parseComputerAction(call({ action: 'type_element', app: 'safari', element_index: 12, text: 'world', ...base }));
    expect(needsComputerApproval(typeEl)).toBe(true);

    const waitEl = parseComputerAction(call({ action: 'wait_for', app: 'safari', text: 'Saved', ...base, risk: 'read' }));
    expect(needsComputerApproval(waitEl)).toBe(false);
  });

  it('blocks destructive system shortcuts', () => {
    expect(() => parseComputerAction(call({ action: 'hotkey', shortcut: 'cmd+q', ...base }))).toThrow('system_shortcut_blocked');
    expect(() => parseComputerAction(call({ action: 'hotkey', shortcut: 'quit', ...base }))).toThrow('system_shortcut_blocked');
  });
});

describe('capture coordinates', () => {
  it('maps grid positions to global display points, whatever the screenshot size', () => {
    expect(capturePoint(500, 250, { x: -1440, y: 100, width: 1440, height: 900 })).toEqual({ x: -720, y: 325 });
  });
});
