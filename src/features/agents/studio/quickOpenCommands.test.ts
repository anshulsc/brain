import { describe, expect, it } from 'vitest';

import {
  clampQuickOpenSelection,
  moveQuickOpenSelection,
  rankWorkspaceCommands,
  type WorkspaceCommand,
} from './quickOpenCommands';

const COMMANDS: readonly WorkspaceCommand[] = [
  {
    id: 'new-agent',
    title: 'New Agent Session',
    detail: 'Start an agent session',
    keywords: ['chat'],
  },
  {
    id: 'new-terminal',
    title: 'New Terminal',
    detail: 'Open an interactive shell',
    keywords: ['pty'],
  },
  {
    id: 'open-git',
    title: 'Open Git Workbench',
    detail: 'Review branches and commits',
    keywords: ['source control'],
  },
  {
    id: 'open-spec',
    title: 'Open Spec Studio',
    detail: 'Draft a specification',
    keywords: ['terminal planning'],
  },
];

describe('workspace command ranking', () => {
  it('keeps declared order for an empty query', () => {
    expect(rankWorkspaceCommands(COMMANDS, '').map((command) => command.id)).toEqual([
      'new-agent',
      'new-terminal',
      'open-git',
      'open-spec',
    ]);
  });

  it('ranks exact and prefix titles before keyword and fuzzy matches', () => {
    expect(rankWorkspaceCommands(COMMANDS, 'new terminal')[0]?.id).toBe('new-terminal');
    expect(rankWorkspaceCommands(COMMANDS, 'new').map((command) => command.id)).toEqual([
      'new-terminal',
      'new-agent',
    ]);
    expect(rankWorkspaceCommands(COMMANDS, 'source control')[0]?.id).toBe('open-git');
    expect(rankWorkspaceCommands(COMMANDS, 'ogwb')[0]?.id).toBe('open-git');
  });

  it('filters unmatched commands and applies the result limit', () => {
    expect(rankWorkspaceCommands(COMMANDS, 'not-a-command')).toEqual([]);
    expect(rankWorkspaceCommands(COMMANDS, 'open', 1)).toHaveLength(1);
  });
});

describe('quick open selection navigation', () => {
  it('wraps in both directions and clamps stale selections', () => {
    expect(moveQuickOpenSelection(0, 4, -1)).toBe(3);
    expect(moveQuickOpenSelection(3, 4, 1)).toBe(0);
    expect(moveQuickOpenSelection(12, 4, 1)).toBe(0);
    expect(moveQuickOpenSelection(0, 0, 1)).toBe(0);
    expect(clampQuickOpenSelection(12, 4)).toBe(3);
    expect(clampQuickOpenSelection(0, 0)).toBe(0);
  });
});
