/**
 * A project's to-do list, derived (CLAUDE.md §Data — one fact, one home).
 *
 * Nothing new is stored. A to-do is an ordinary `task` node joined to its project
 * by a `part_of` edge, exactly as DATAMODEL.md §4 already describes, so it shows
 * up in Today, search and the graph like any other task. The list, its progress
 * and its history are all read off those nodes' status and `completedAt`.
 */
import { toDate } from '@/core/utils/dates';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

export interface ProjectTodos {
  /** Still to do, oldest first: a list is worked from the top. */
  open: BrainNode[];
  /** Finished, most recent first: the history. */
  done: BrainNode[];
  /** Done over everything not dropped, or null with no tasks: unknown, not 0%. */
  progress: number | null;
}

const time = (value: unknown): number => toDate(value)?.getTime() ?? 0;

export function projectTodos(
  projectId: string,
  nodes: readonly BrainNode[],
  edges: readonly Edge[],
): ProjectTodos {
  const taskIds = new Set(
    edges.filter((edge) => edge.rel === 'part_of' && edge.to === projectId).map((edge) => edge.from),
  );
  // A dropped task is neither owed nor achieved, so it counts on neither side.
  const tasks = nodes.filter(
    (node) => node.type === 'task' && taskIds.has(node.id) && !node.archived && node.status !== 'dropped',
  );
  const open = tasks
    .filter((task) => task.status !== 'done')
    .sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const done = tasks
    .filter((task) => task.status === 'done')
    .sort((a, b) => time(b.completedAt ?? b.updatedAt) - time(a.completedAt ?? a.updatedAt));
  return { open, done, progress: tasks.length === 0 ? null : done.length / tasks.length };
}
