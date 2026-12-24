import { HEALTH_KINDS } from '@/core/domain/events';
import { describeCalendarMutation } from '@/features/calendar/lib/describe';
import type { BrainNode } from '@/types/node';
import type { Change, Snapshot } from './tools';

export interface ChangeCard {
  verb: string;
  title: string;
  rows: [label: string, value: string][];
}

const show = (value: unknown): string =>
  Array.isArray(value)
    ? value.join(', ')
    : typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : String(value);

function detailRows(parts: Record<string, unknown>): [string, string][] {
  return Object.entries(parts).flatMap(([key, value]): [string, string][] => {
    if (value === undefined || key === 'title' || key === 'type') return [];
    if (key === 'fields' && typeof value === 'object' && value !== null) {
      return Object.entries(value).map(([field, inner]): [string, string] => [field, show(inner)]);
    }
    return [[key, show(value)]];
  });
}

function audienceRows(
  node: BrainNode | undefined,
  snapshot: Snapshot,
  viewOnly = false,
): [string, string][] {
  const readers = node?.readers ?? [];
  if (!node || readers.length === 0) return [];
  const editors = new Set(node.editors ?? []);
  const names = readers.map((uid) => {
    const name = snapshot.members?.find((member) => member.id === uid)?.username ?? uid;
    return `${name} (${viewOnly || !editors.has(uid) ? 'view only' : 'can edit'})`;
  });
  return [['Shared with', names.join(', ')]];
}

/** Human-readable approval card describing a proposed write before user confirmation. */
export function describeChange(change: Change, snapshot: Snapshot): ChangeCard {
  const title = (id: string): string => snapshot.nodes.find((node) => node.id === id)?.title ?? id;
  switch (change.kind) {
    case 'capture':
      return { verb: 'Capture to inbox', title: change.text, rows: change.url ? [['url', change.url]] : [] };
    case 'create':
      return {
        verb: change.captureId ? `Promote capture to ${change.node.type}` : `Create ${change.node.type}`,
        title: change.node.title,
        rows: [...detailRows({ ...change.node }), ...(change.due ? [['due', change.due] as [string, string]] : [])],
      };
    case 'update':
      return {
        verb: `Edit ${change.type}`,
        title: change.title,
        rows: [
          ...(change.patch.title !== undefined ? [['title', change.patch.title] as [string, string]] : []),
          ...detailRows({ ...change.patch }),
          ...(change.due ? [['due', change.due] as [string, string]] : []),
          ...audienceRows(snapshot.nodes.find((node) => node.id === change.id), snapshot),
        ],
      };
    case 'todo':
      return {
        verb: 'Add to-do',
        title: change.title,
        rows: [
          ['project', change.projectTitle],
          ...audienceRows(snapshot.nodes.find((node) => node.id === change.projectId), snapshot, true),
        ],
      };
    case 'todos':
      return {
        verb: `Add ${String(change.titles.length)} project steps`,
        title: change.projectTitle,
        rows: [
          ['steps', change.titles.map((step, index) => `${String(index + 1)}. ${step}`).join('\n')],
          ...(change.nextAction ? [['next action', change.nextAction] as [string, string]] : []),
          ...audienceRows(snapshot.nodes.find((node) => node.id === change.projectId), snapshot, true),
        ],
      };
    case 'log': {
      const meta = HEALTH_KINDS.find(({ kind }) => kind === change.what);
      return {
        verb: `Log ${change.what}`,
        title: meta ? meta.format(change.value) : String(change.value),
        rows: [['date', change.date]],
      };
    }
    case 'link': {
      const from = snapshot.nodes.find((node) => node.id === change.from);
      const to = snapshot.nodes.find((node) => node.id === change.to);
      const impact = [from, to].flatMap((project) => {
        const other = project === from ? to : from;
        if (!project || project.type !== 'project' || !other) return [];
        return audienceRows(project, snapshot, other.type !== 'note').map(
          ([, names]) => [`Sharing from ${project.title}`, names] as [string, string],
        );
      });
      return {
        verb: 'Link',
        title: `${title(change.from)} → ${title(change.to)}`,
        rows: [
          ['relation', change.rel.replace(/_/g, ' ')],
          ...(change.note ? [['note', change.note] as [string, string]] : []),
          ...impact,
        ],
      };
    }
    case 'tick':
      return {
        verb: 'Tick habit',
        title: change.habit.title,
        rows: [['date', change.date], ...audienceRows(change.habit, snapshot, true)],
      };
    case 'untick':
      return {
        verb: 'Untick habit',
        title: change.habit.title,
        rows: [['date', change.date], ...audienceRows(change.habit, snapshot, true)],
      };
    case 'calendar':
      return describeCalendarMutation(change.mutation, change.calendarName);
    case 'orchestrate':
      return {
        verb: `Start ${String(change.input.tasks.length)}-task agent run`,
        title: change.input.objective,
        rows: [
          ...(change.input.repoPath ? [['repo', change.input.repoPath] as [string, string]] : []),
          [
            'tasks',
            change.input.tasks
              .map((t, i) => `${String(i + 1)}. [${t.agentId}${t.worktreeMode === 'new-branch' ? ' · worktree' : ''}] ${t.title}`)
              .join('\n'),
          ],
        ],
      };
    case 'mcpTool':
      return {
        verb: `Run MCP tool ${change.toolName}`,
        title: `${change.serverName}.${change.toolName}`,
        rows: [
          ...(change.workspacePath ? [['workspace', change.workspacePath] as [string, string]] : []),
          ['arguments', JSON.stringify(change.arguments, null, 2)],
        ],
      };
    case 'archive':
      return {
        verb: 'Archive',
        title: change.title,
        rows: audienceRows(snapshot.nodes.find((node) => node.id === change.id), snapshot),
      };
    case 'share': {
      const person = snapshot.members?.find((member) => member.id === change.personId)?.username ?? change.personId;
      const role = change.role === 'edit' ? 'can edit' : change.role === 'view' ? 'can view' : 'no access';
      const previous = change.previous === 'edit' ? 'can edit' : change.previous === 'view' ? 'can view' : 'no access';
      return {
        verb: 'Change sharing',
        title: change.title,
        rows: [
          ['person', person],
          ['access', `${previous} → ${role}`],
          ...audienceRows(snapshot.nodes.find((node) => node.id === change.id), snapshot),
        ],
      };
    }
    case 'bulkTag': {
      const impact = change.ids.flatMap((id) => {
        const node = snapshot.nodes.find((candidate) => candidate.id === id);
        return audienceRows(node, snapshot).map(
          ([, names]) => [`${node?.title ?? id} shared with`, names] as [string, string],
        );
      });
      return {
        verb: `${change.remove ? 'Remove' : 'Add'} tag on ${String(change.ids.length)} ${change.ids.length === 1 ? 'node' : 'nodes'}`,
        title: `#${change.tag}`,
        rows: [
          ['nodes', change.titles.map((t) => `• ${t}`).join('\n')],
          ...impact,
        ],
      };
    }
  }
}
