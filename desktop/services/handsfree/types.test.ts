import { describe, expect, it } from 'vitest';
import { HANDS_FREE_IDLE, isHandsFreeCommand, isHandsFreeLevel, isHandsFreeState, mergeHandsFreeState } from '../../../shared/ipc/handsfree.js';

describe('hands-free bridge validation', () => {
  it('accepts the idle projection and explicit decisions', () => {
    expect(isHandsFreeState(HANDS_FREE_IDLE)).toBe(true);
    expect(isHandsFreeCommand({ kind: 'start' })).toBe(true);
    expect(isHandsFreeCommand({ kind: 'chat-mode' })).toBe(true);
    expect(isHandsFreeCommand({ kind: 'decide', callId: 'call-1', approve: true })).toBe(true);
  });

  it('rejects malformed state and commands', () => {
    expect(isHandsFreeState({ ...HANDS_FREE_IDLE, level: 2 })).toBe(false);
    expect(isHandsFreeState({ ...HANDS_FREE_IDLE, status: 'unknown' })).toBe(false);
    expect(isHandsFreeState({ ...HANDS_FREE_IDLE, approvals: [{ callId: 'x' }] })).toBe(false);
    expect(isHandsFreeCommand({ kind: 'decide', callId: '', approve: true })).toBe(false);
    expect(isHandsFreeCommand({ kind: 'decide', callId: 'x', approve: 'yes' })).toBe(false);
    expect(isHandsFreeCommand({ kind: 'delete-everything' })).toBe(false);
    expect(isHandsFreeState({ ...HANDS_FREE_IDLE, heard: 5 })).toBe(false);
    expect([0, 0.4, 1].every(isHandsFreeLevel)).toBe(true);
    expect([-0.1, 1.1, Number.NaN, '0.5'].some(isHandsFreeLevel)).toBe(false);
  });

  it('overlays an active computer approval without losing Brain approvals', () => {
    const brain = {
      ...HANDS_FREE_IDLE,
      active: true,
      status: 'listening' as const,
      approvals: [{ callId: 'brain-1', verb: 'Edit', title: 'Brain change', rows: [], preview: null }],
    };
    const computer = {
      ...brain,
      preview: 'data:image/png;base64,cG5n',
    };
    const state = mergeHandsFreeState(brain, {
      active: true,
      status: 'approval',
      caption: 'Approve the computer action',
      detail: 'One exact action',
      approval: { callId: 'computer:1', verb: 'Computer action', title: 'Submit', rows: [], preview: computer.preview },
    });
    expect(state.approvals.map(({ callId }) => callId)).toEqual(['brain-1', 'computer:1']);
    expect(isHandsFreeState(state)).toBe(true);
  });
});
