import { describe, expect, it } from 'vitest';

import { DESKTOP_ROUTES, isDesktopCommand } from '@shared/ipc/commands';
import { GO_TO } from '@/core/utils/keymap';

describe('desktop commands', () => {
  it('sends the Go menu only to routes the G chord already reaches', () => {
    const reachable = new Set(Object.values(GO_TO).map(({ to }) => to));
    for (const { to } of DESKTOP_ROUTES) expect(reachable).toContain(to);
  });

  it('keeps ⌘1–⌘9 on the original entries and adds Calendar and Agent Studio without numeric accelerators', () => {
    expect(DESKTOP_ROUTES.map(({ to }) => to)).toEqual([
      '/', '/morning', '/focus', '/library', '/graph', '/garden', '/timeline', '/review', '/inbox', '/calendar', '/agents',
    ]);
  });

  it.each(['capture', 'settings', 'go:/', 'go:/graph', 'go:/agents'])('accepts %s', (command) => {
    expect(isDesktopCommand(command)).toBe(true);
  });

  it.each(['go:/nowhere', 'go:https://example.com', 'quit', '', 7, null])(
    'rejects %s',
    (command) => {
      expect(isDesktopCommand(command)).toBe(false);
    },
  );
});
