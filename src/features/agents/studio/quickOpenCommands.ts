export type WorkspaceCommandId =
  | 'new-agent'
  | 'new-terminal'
  | 'open-preview'
  | 'open-git'
  | 'open-spec'
  | 'open-changes'
  | 'toggle-split'
  | 'toggle-inspector';

export interface WorkspaceCommand {
  id: WorkspaceCommandId;
  title: string;
  detail: string;
  keywords: readonly string[];
  shortcut?: readonly string[];
}

function fuzzyScore(value: string, query: string): number {
  let queryIndex = 0;
  let firstMatch = -1;
  let previousMatch = -2;
  let gaps = 0;
  for (let index = 0; index < value.length && queryIndex < query.length; index += 1) {
    if (value[index] !== query[queryIndex]) continue;
    if (firstMatch < 0) firstMatch = index;
    if (previousMatch >= 0 && index > previousMatch + 1) gaps += 1;
    previousMatch = index;
    queryIndex += 1;
  }
  return queryIndex === query.length ? 100 - Math.min(60, gaps * 4 + firstMatch) : 0;
}

function commandScore(command: WorkspaceCommand, query: string): number {
  const title = command.title.toLowerCase();
  if (title === query) return 1_200;
  if (title.startsWith(query)) return 1_000 - title.length;
  if (title.split(/\s+/).some((word) => word.startsWith(query))) return 850 - title.length;
  const titleIndex = title.indexOf(query);
  if (titleIndex >= 0) return 700 - titleIndex;
  for (const keyword of command.keywords) {
    const normalized = keyword.toLowerCase();
    if (normalized === query) return 600;
    if (normalized.includes(query)) return 500 - normalized.indexOf(query);
  }
  if (command.detail.toLowerCase().includes(query)) return 300;
  return fuzzyScore(title, query);
}

export function rankWorkspaceCommands(
  commands: readonly WorkspaceCommand[],
  rawQuery: string,
  limit = 30,
): WorkspaceCommand[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return commands.slice(0, limit);
  return commands
    .map((command, index) => ({ command, index, score: commandScore(command, query) }))
    .filter((result) => result.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, limit)
    .map((result) => result.command);
}

export function clampQuickOpenSelection(selectedIndex: number, resultCount: number): number {
  return Math.max(0, Math.min(selectedIndex, resultCount - 1));
}

export function moveQuickOpenSelection(
  selectedIndex: number,
  resultCount: number,
  delta: 1 | -1,
): number {
  if (resultCount <= 0) return 0;
  return (clampQuickOpenSelection(selectedIndex, resultCount) + delta + resultCount) % resultCount;
}
