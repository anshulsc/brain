import { describe, expect, it } from 'vitest';

import { projectTodos } from '@/core/domain/todos';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

const task = (id: string, status: string, over: Partial<BrainNode> = {}): BrainNode =>
  ({ id, type: 'task', title: id, status, areas: ['craft'], tags: [], fields: {}, pinned: false, archived: false, createdAt: new Date(2026, 0, Number(id.slice(1))), ...over }) as unknown as BrainNode;
const part = (from: string, to = 'p'): Edge => ({ id: `${from}-${to}`, from, to, rel: 'part_of' }) as Edge;

describe('projectTodos', () => {
  const nodes = [
    task('t3', 'todo'),
    task('t1', 'doing'),
    task('t2', 'done', { completedAt: new Date(2026, 5, 1) } as unknown as Partial<BrainNode>),
    task('t4', 'done', { completedAt: new Date(2026, 5, 9) } as unknown as Partial<BrainNode>),
    task('t5', 'dropped'),
    task('t6', 'todo', { archived: true }),
    task('t7', 'todo'),
  ];
  const edges = [...['t1', 't2', 't3', 't4', 't5', 't6'].map((id) => part(id)), part('t7', 'other'), { ...part('t7'), rel: 'relates_to' } as Edge];

  it('keeps only this project’s tasks, open oldest first and done newest first', () => {
    const todos = projectTodos('p', nodes, edges);
    expect(todos.open.map((t) => t.id)).toEqual(['t1', 't3']);
    expect(todos.done.map((t) => t.id)).toEqual(['t4', 't2']);
  });

  it('measures progress over what is owed, ignoring dropped and archived', () => {
    expect(projectTodos('p', nodes, edges).progress).toBe(0.5);
  });

  it('reports no progress, not zero, for a project with no tasks', () => {
    expect(projectTodos('empty', nodes, edges).progress).toBeNull();
  });
});
