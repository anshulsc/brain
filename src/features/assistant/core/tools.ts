/**
 * What the assistant can do, as data and pure functions.
 *
 * A read runs at once and returns text for the model. A write never runs here:
 * it is validated into a `Change`, which the panel shows to the owner and applies
 * only on approval, through lib/mutations like every other write. Typed chat also
 * exposes read-only specialist delegation; live voice keeps the base TOOLS list.
 *
 * Reads hand over the minimum. Lists carry no bodies, and the two fields the
 * repository itself treats as sensitive (third-party emails, private fit scores)
 * are withheld unless the owner's own words asked about them.
 */
import { HEALTH_KINDS, indexTicks, isDue, isTicked, today, type HealthKindMeta } from '@/core/domain/events';
import { isTimeable } from '@/core/state/session';
import { isMemoryDay, looksSecret, type MemoryDraft } from './memory';
import { MAX_MEMORY_RESULTS } from './memoryRetrieval';
import { GO_TO } from '@/core/utils/keymap';
import type { NewNode, NodePatch } from '@/core/data/mutations';
import { FIELDS_BY_TYPE } from '@/core/data/schema';
import { searchNodes } from '@/core/domain/search';
import { addDays } from 'date-fns';

import { toDate, toIsoDate } from '@/core/utils/dates';
import { projectTodos } from '@/core/domain/todos';
import { isoDay } from '@/core/domain/events';
import { EDGE_RELS, type Edge, type EdgeRel } from '@/types/edge';
import type { BrainEvent, Capture } from '@/types/event';
import { AREA_IDS, NODE_TYPES, STATUS_BY_TYPE, type AreaId, type BrainNode, type NodeType, type ShareRole } from '@/types/node';
import type { AiToolCall } from '@/core/desktop/aiBridge';
import type { OrchCreateRunInput, OrchTaskSpecInput, OrchWorktreeMode } from '@/core/desktop/orchestrationBridge';
import type { CalendarMutation } from '@/core/desktop/calendarBridge';
import { describeChange, type ChangeCard } from './describeChange';
import { DELEGATION_TOOLS, ORCHESTRATOR_TOOLS, TOOLS } from './toolDeclarations';
import {
  listRegisteredAssistantTools,
  registerAssistantTool,
  runRegisteredAssistantTool,
  unregisterAssistantTool,
  type AssistantToolPlugin,
} from './toolRegistry';

export {
  DELEGATION_TOOLS,
  describeChange,
  listRegisteredAssistantTools,
  ORCHESTRATOR_TOOLS,
  registerAssistantTool,
  TOOLS,
  unregisterAssistantTool,
  type AssistantToolPlugin,
  type ChangeCard,
};

export interface Snapshot {
  nodes: readonly BrainNode[];
  edges: readonly Edge[];
  captures: readonly Capture[];
  events: readonly BrainEvent[];
  members?: readonly { id: string; username: string; active?: boolean }[];
}

export type Change =
  | { kind: 'capture'; text: string; url?: string }
  | { kind: 'create'; node: NewNode; captureId?: string; due?: string }
  | { kind: 'update'; id: string; type: NodeType; title: string; patch: NodePatch; due?: string }
  /** A to-do added inside a project: a task node and its part_of link, as one change. */
  | { kind: 'todo'; projectId: string; projectTitle: string; title: string; areas: AreaId[] }
  /** One of the once-a-day health logs. Logging the same kind again that day replaces it. */
  | { kind: 'log'; what: HealthKindMeta['kind']; value: number; unit: string; date: string }
  | { kind: 'link'; from: string; to: string; rel: EdgeRel; note?: string }
  | { kind: 'tick'; habit: BrainNode; date: string }
  | { kind: 'untick'; habit: BrainNode; date: string }
  | { kind: 'archive'; id: string; title: string }
  | { kind: 'share'; id: string; title: string; personId: string; role: ShareRole | null; previous: ShareRole | null }
  | { kind: 'bulkTag'; ids: string[]; titles: string[]; tag: string; remove: boolean }
  | { kind: 'todos'; projectId: string; projectTitle: string; areas: AreaId[]; titles: string[]; nextAction: string }
  | { kind: 'calendar'; mutation: CalendarMutation; calendarName: string }
  | { kind: 'orchestrate'; input: OrchCreateRunInput }
  | { kind: 'mcpTool'; workspacePath: string | null; serverName: string; toolName: string; arguments: Record<string, unknown> };

export type Outcome =
  | { kind: 'result'; content: string; note: string; isError?: boolean; nodeId?: string }
  | { kind: 'change'; change: Change }
  | { kind: 'page'; url: string }
  | { kind: 'search'; query: string }
  | { kind: 'deepSearch'; queries: string[] }
  | { kind: 'compare'; question: string; urls: string[] }
  | { kind: 'research'; question: string; queries: string[]; brainQueries: string[]; readSources: number }
  | { kind: 'retrieve'; queries: string[]; includeLinked: boolean; limit: number }
  | { kind: 'pdf'; url: string }
  | { kind: 'focus'; nodeId: string; title: string }
  | { kind: 'view' }
  | { kind: 'computer'; goal: string }
  | { kind: 'remember'; draft: MemoryDraft; origin: 'observed' | 'inferred' }
  | { kind: 'recall'; query: string; asOf: string | null; includeHistory: boolean; limit: number }
  | { kind: 'forget'; id: string }
  | { kind: 'resolveConflict'; id: string }
  | { kind: 'note'; request: { op: 'read' | 'remove'; name: string } | { op: 'write'; name: string; content: string } }
  | { kind: 'delegate'; role: 'research' | 'planning'; task: string; context: string }
  | { kind: 'listCliAgents' }
  | { kind: 'listOrchRuns' }
  | { kind: 'inspectOrchRun'; runId: string }
  | { kind: 'open'; nodeId?: string; route?: string };

export const PRIVATE_FIELDS = ['email', 'fitScore'] as const;
/** The owner asked about them in so many words — the only thing that lifts the withholding. */
export const asksForPrivate = (text: string): boolean => /e-?mail|fit[\s_-]?score/i.test(text);

const BODY_LIMIT = 6000;
const ROUTES = [...new Set(Object.values(GO_TO).map(({ to }) => to))];

const fail = (content: string): Outcome => ({ kind: 'result', content, note: content, isError: true });
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const strings = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.map((item) => item.trim()) : null;
const queryList = (value: unknown): string[] | null => {
  const queries = strings(value);
  return queries ? [...new Set(queries.filter(Boolean))].slice(0, 4) : null;
};
const isArea = (value: string): value is AreaId => AREA_IDS.some((area) => area === value);
const isType = (value: string): value is NodeType => NODE_TYPES.some((type) => type === value);

function row(node: BrainNode) {
  return {
    id: node.id,
    type: node.type,
    title: node.title,
    areas: node.areas,
    ...(node.status ? { status: node.status } : {}),
    ...(node.tags.length > 0 ? { tags: node.tags } : {}),
    ...(node.summary ? { summary: node.summary.slice(0, 160) } : {}),
  };
}

export function publicFields(fields: Record<string, unknown>, allowPrivate: boolean): Record<string, unknown> {
  if (allowPrivate) return fields;
  return Object.fromEntries(
    Object.entries(fields).filter(([key]) => !PRIVATE_FIELDS.some((hidden) => hidden === key)),
  );
}

/** The parts of a node body shared by create and update. Returns an error string on bad input. */
function nodeParts(input: Record<string, unknown>, type: NodeType): NodePatch | string {
  const patch: NodePatch = {};
  for (const key of ['title', 'summary', 'body', 'url'] as const) {
    if (typeof input[key] === 'string') patch[key] = input[key].trim();
  }
  if (input.title !== undefined && !patch.title) return 'title must not be empty.';
  if (input.areas !== undefined) {
    const areas = strings(input.areas);
    if (!areas || areas.length === 0 || !areas.every(isArea)) return `areas must be one or more of: ${AREA_IDS.join(', ')}.`;
    patch.areas = areas;
  }
  if (input.tags !== undefined) {
    const tags = strings(input.tags);
    if (!tags) return 'tags must be a list of strings.';
    patch.tags = tags.filter(Boolean);
  }
  if (input.status !== undefined) {
    const allowed: readonly string[] = STATUS_BY_TYPE[type];
    const status = str(input.status);
    if (!allowed.includes(status)) {
      return allowed.length > 0
        ? `status for a ${type} must be one of: ${allowed.join(', ')}.`
        : `a ${type} has no status.`;
    }
    patch.status = status;
  }
  if (input.fields !== undefined) {
    const parsed = FIELDS_BY_TYPE[type].safeParse(input.fields);
    if (!parsed.success) {
      return `fields are invalid for a ${type}: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`;
    }
    patch.fields = parsed.data;
  }
  return patch;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BAD_DATE = 'dates must be YYYY-MM-DD.';
/** '' when no date was passed, null when one was passed and is not a date. */
const dueDate = (value: unknown): string | null => (value === undefined ? '' : ISO_DATE.test(str(value)) ? str(value) : null);

const DONE = new Set(['done', 'dropped', 'completed', 'finished', 'abandoned', 'shipped', 'dead', 'decided', 'killed', 'read', 'watched', 'consumed']);

interface Dated {
  date: string;
  what: string;
  node: BrainNode;
}

/** Every date a node carries that is something to act on, not a record of the past. */
function datesOf(node: BrainNode): Dated[] {
  const out: Dated[] = [];
  if (node.dueAt) out.push({ date: toIsoDate(node.dueAt), what: 'due', node });
  for (const [key, what] of [['deadline', 'deadline'], ['targetAt', 'target']] as const) {
    const value = node.fields[key];
    if (typeof value === 'string' && ISO_DATE.test(value)) out.push({ date: value, what, node });
  }
  return out;
}

/** Everything dated between long overdue and `days` from now, soonest first. */
export function dueWithin(nodes: readonly BrainNode[], days: number): Dated[] {
  const until = isoDay(addDays(new Date(), days));
  return nodes
    .filter((node) => !node.archived && !DONE.has(node.status ?? ''))
    .flatMap(datesOf)
    .filter(({ date }) => date <= until)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** How far `list_due` looks when the model does not say. */
export const DUE_DAYS = 7;

function listDue(input: Record<string, unknown>, snapshot: Snapshot): Outcome {
  const days = Math.min(365, Math.max(1, typeof input.days === 'number' ? input.days : DUE_DAYS));
  const now = today();
  const until = isoDay(addDays(new Date(), days));
  const items = dueWithin(snapshot.nodes, days);
  return {
    kind: 'result',
    content: JSON.stringify({
      today: now,
      until,
      items: items.map(({ date, what, node }) => ({ date, what, overdue: date < now, id: node.id, type: node.type, title: node.title, status: node.status })),
    }),
    note: `Checked dates to ${until}: ${String(items.length)} found`,
  };
}

function recentActivity(input: Record<string, unknown>, snapshot: Snapshot): Outcome {
  const days = Math.min(90, Math.max(1, typeof input.days === 'number' ? input.days : 7));
  const since = isoDay(addDays(new Date(), -(days - 1)));
  const title = (id: string | undefined): string => snapshot.nodes.find((node) => node.id === id)?.title ?? 'something since removed';
  const events = snapshot.events.filter((event) => event.date >= since);
  const tally = (kind: string): Record<string, number> => {
    const totals: Record<string, number> = {};
    for (const event of events) {
      if (event.kind !== kind) continue;
      const key = title(event.nodeId);
      totals[key] = (totals[key] ?? 0) + (kind === 'session' ? (event.value ?? 0) : 1);
    }
    return totals;
  };
  const daily = Object.fromEntries(
    HEALTH_KINDS.map(({ kind, unit }) => [
      kind,
      { unit, by_date: Object.fromEntries(events.filter((event) => event.kind === kind).map((event) => [event.date, event.value])) },
    ]),
  );
  return {
    kind: 'result',
    content: JSON.stringify({ since, days, habit_ticks: tally('habit_tick'), focus_minutes: tally('session'), daily }),
    note: `Looked at the last ${String(days)} days`,
  };
}

function createNode(input: Record<string, unknown>, snapshot: Snapshot): Outcome {
  const type = str(input.type);
  if (!isType(type)) return fail(`type must be one of: ${NODE_TYPES.join(', ')}.`);
  const parts = nodeParts(input, type);
  if (typeof parts === 'string') return fail(parts);
  if (!parts.title || !parts.areas) return fail('title and areas are required.');
  const captureId = str(input.capture_id);
  if (captureId && !snapshot.captures.some((capture) => capture.id === captureId)) {
    return fail(`No untriaged capture has id ${captureId}.`);
  }
  const { title, areas, tags, summary, body, status, url, fields } = parts;
  const node: NewNode = {
    type,
    title,
    areas,
    ...(tags ? { tags } : {}),
    ...(summary ? { summary } : {}),
    ...(body ? { body } : {}),
    ...(status ? { status } : {}),
    ...(url ? { url } : {}),
    ...(fields ? { fields } : {}),
  };
  const due = dueDate(input.due);
  if (due === null) return fail(BAD_DATE);
  return { kind: 'change', change: { kind: 'create', node, ...(captureId ? { captureId } : {}), ...(due ? { due } : {}) } };
}

function updateNode(input: Record<string, unknown>, node: BrainNode): Outcome {
  const parts = nodeParts(input, node.type);
  if (typeof parts === 'string') return fail(parts);
  const patch: NodePatch = { ...parts };
  if (input.priority !== undefined) {
    if (input.priority !== 'low' && input.priority !== 'medium' && input.priority !== 'high') {
      return fail('priority must be low, medium or high.');
    }
    patch.priority = input.priority;
  }
  if (typeof input.pinned === 'boolean') patch.pinned = input.pinned;
  const due = dueDate(input.due);
  if (due === null) return fail(BAD_DATE);
  if (Object.keys(patch).length === 0 && !due) return fail('Nothing to change was passed.');
  return { kind: 'change', change: { kind: 'update', id: node.id, type: node.type, title: node.title, patch, ...(due ? { due } : {}) } };
}

export function runTool(call: AiToolCall, snapshot: Snapshot, allowPrivate: boolean): Outcome {
  const { input } = call;
  const find = (id: unknown): BrainNode | undefined => snapshot.nodes.find((node) => node.id === str(id));
  const missing = (id: unknown): Outcome => fail(`No node has id "${str(id)}". Use search_nodes to find the id.`);

  switch (call.name) {
    case 'search_nodes': {
      const type = str(input.type);
      const area = str(input.area);
      const limit = Math.min(30, Math.max(1, typeof input.limit === 'number' ? input.limit : 12));
      const pool = snapshot.nodes.filter(
        (node) => (!type || node.type === type) && (!area || node.areas.some((a) => a === area)),
      );
      const query = str(input.query);
      const found = query ? searchNodes(pool, query, limit).map((hit) => hit.node) : pool.slice(0, limit);
      return {
        kind: 'result',
        content: JSON.stringify({ matches: found.map(row), total_in_scope: pool.length }),
        note: `Searched ${query ? `“${query}”` : [type, area].filter(Boolean).join(' in ') || 'everything'}: ${found.length === pool.length || query ? `${String(found.length)} found` : `${String(found.length)} of ${String(pool.length)} shown`}`,
      };
    }
    case 'get_node': {
      const node = find(input.id);
      if (!node) return missing(input.id);
      const links = snapshot.edges.flatMap((edge) => {
        const other = edge.from === node.id ? edge.to : edge.to === node.id ? edge.from : null;
        const target = other === null ? undefined : find(other);
        return target
          ? [{ rel: edge.rel, direction: edge.from === node.id ? 'out' : 'in', id: target.id, title: target.title }]
          : [];
      });
      const body = node.body ?? '';
      return {
        kind: 'result',
        content: JSON.stringify({
          ...row(node),
          summary: node.summary,
          body: body.slice(0, BODY_LIMIT),
          ...(body.length > BODY_LIMIT ? { body_truncated_at: BODY_LIMIT, body_length: body.length } : {}),
          priority: node.priority,
          url: node.url,
          pinned: node.pinned,
          due: node.dueAt ? toIsoDate(node.dueAt) : undefined,
          fields: publicFields(node.fields, allowPrivate),
          links,
        }),
        note: `Read “${node.title}”`,
        nodeId: node.id,
      };
    }
    case 'list_inbox':
      return {
        kind: 'result',
        content: JSON.stringify(snapshot.captures.map(({ id, text: body, url }) => ({ id, text: body, url }))),
        note: `Read the inbox: ${String(snapshot.captures.length)} waiting`,
      };
    case 'list_habits': {
      const date = today();
      const ticks = indexTicks(snapshot.events);
      const habits = snapshot.nodes
        .filter((node) => node.type === 'habit' && isDue(node, new Date()))
        .map((habit) => ({ id: habit.id, title: habit.title, ticked: isTicked(ticks, habit.id, date) }));
      return { kind: 'result', content: JSON.stringify({ date, habits }), note: 'Checked today’s habits' };
    }
    case 'list_due':
      return listDue(input, snapshot);
    case 'get_project': {
      const project = find(input.id);
      if (!project) return missing(input.id);
      if (project.type !== 'project') return fail(`“${project.title}” is a ${project.type}, not a project.`);
      const todos = projectTodos(project.id, snapshot.nodes, snapshot.edges);
      return {
        kind: 'result',
        content: JSON.stringify({
          ...row(project),
          next_action: project.fields.nextAction,
          target: project.fields.targetAt,
          progress: todos.progress === null ? 'no to-dos yet' : `${String(todos.done.length)} of ${String(todos.open.length + todos.done.length)} done`,
          open: todos.open.map((task) => ({ id: task.id, title: task.title, status: task.status })),
          done: todos.done.slice(0, 15).map((task) => ({ id: task.id, title: task.title, completed: toIsoDate(task.completedAt ?? task.updatedAt) })),
        }),
        note: `Read the project “${project.title}”`,
        nodeId: project.id,
      };
    }
    case 'list_recent': {
      const days = Math.min(365, Math.max(1, typeof input.days === 'number' ? input.days : 7));
      const since = addDays(new Date(), -days).getTime();
      const type = str(input.type);
      const when = (node: BrainNode): number => toDate(node.updatedAt)?.getTime() ?? 0;
      const recent = snapshot.nodes
        .filter((node) => (!type || node.type === type) && when(node) >= since)
        .sort((a, b) => when(b) - when(a));
      return {
        kind: 'result',
        content: JSON.stringify({
          total: recent.length,
          nodes: recent.slice(0, 30).map((node) => ({ ...row(node), edited: toIsoDate(node.updatedAt), created: toIsoDate(node.createdAt) })),
        }),
        note: `Looked at what changed in ${String(days)} days: ${String(recent.length)} found`,
      };
    }
    case 'list_unlinked': {
      const type = str(input.type);
      const linked = new Set(snapshot.edges.flatMap((edge) => [edge.from, edge.to]));
      const loose = snapshot.nodes.filter(
        (node) => !linked.has(node.id) && node.type !== 'habit' && node.type !== 'ritual' && node.type !== 'area' && (!type || node.type === type),
      );
      return {
        kind: 'result',
        content: JSON.stringify({ total: loose.length, nodes: loose.slice(0, 30).map(row) }),
        note: `Found ${String(loose.length)} unlinked`,
      };
    }
    case 'current_view':
      return { kind: 'view' };
    case 'recent_activity':
      return recentActivity(input, snapshot);
    case 'computer_task':
      return str(input.goal) ? { kind: 'computer', goal: str(input.goal) } : fail('a scoped computer-task goal is required.');
    case 'consult_research':
    case 'consult_planner': {
      const task = str(input.task);
      if (!task) return fail('a self-contained specialist task is required.');
      return {
        kind: 'delegate',
        role: call.name === 'consult_planner' ? 'planning' : 'research',
        task,
        context: str(input.context),
      };
    }
    case 'inspect_sharing': {
      const id = str(input.id);
      if (id && !find(id)) return missing(id);
      const nodes = id
        ? [find(id) as BrainNode]
        : snapshot.nodes.filter((node) => Object.keys(node.shares ?? {}).length > 0 || (node.readers?.length ?? 0) > 0);
      return {
        kind: 'result',
        content: JSON.stringify({
          nodes: nodes.map((node) => ({
            id: node.id,
            title: node.title,
            type: node.type,
            direct_shares: node.shares ?? {},
            readers: node.readers ?? [],
            editors: node.editors ?? [],
            linked_project: node.sharedVia ?? null,
          })),
          collaborators: (snapshot.members ?? [])
            .filter((member) => member.active !== false)
            .map((member) => ({ id: member.id, username: member.username })),
          policy: 'Project-linked notes inherit the project role. Other linked nodes are view-only.',
        }),
        note: id ? `Inspected sharing for “${nodes[0]?.title ?? id}”` : `Inspected ${String(nodes.length)} shared nodes`,
      };
    }
    case 'web_search':
      return str(input.query) ? { kind: 'search', query: str(input.query) } : fail('query is required.');
    case 'deep_web_search': {
      const queries = queryList(input.queries);
      return queries?.length ? { kind: 'deepSearch', queries } : fail('queries must contain one to four non-empty strings.');
    }
    case 'deep_research': {
      const queries = queryList(input.queries);
      const brainQueries = input.brain_queries === undefined ? [] : queryList(input.brain_queries);
      if (!str(input.question)) return fail('question is required.');
      if (!queries?.length) return fail('queries must contain one to four non-empty strings.');
      if (!brainQueries) return fail('brain_queries must be a list of up to four non-empty strings.');
      const readSources = typeof input.read_sources === 'number' && Number.isFinite(input.read_sources) ? Math.max(1, Math.min(5, Math.floor(input.read_sources))) : 4;
      return { kind: 'research', question: str(input.question), queries, brainQueries, readSources };
    }
    case 'compare_sources': {
      const question = str(input.question);
      const supplied = strings(input.urls);
      const urls = supplied ? [...new Set(supplied.filter(Boolean))] : [];
      if (!question) return fail('a focused comparison question is required.');
      if (urls.length < 2 || urls.length > 5 || !urls.every((url) => /^https?:\/\/\S+$/.test(url))) {
        return fail('urls must contain two to five distinct http(s) addresses.');
      }
      return { kind: 'compare', question, urls };
    }
    case 'deep_retrieve': {
      const queries = queryList(input.queries);
      if (!queries?.length) return fail('queries must contain one to four non-empty strings.');
      const limit = typeof input.limit === 'number' && Number.isFinite(input.limit) ? Math.max(1, Math.min(10, Math.floor(input.limit))) : 8;
      return { kind: 'retrieve', queries, includeLinked: input.include_linked !== false, limit };
    }
    case 'read_pdf':
      return str(input.url) ? { kind: 'pdf', url: str(input.url) } : fail('url is required.');
    case 'remember':
      if (!str(input.text) || !str(input.topic)) return fail('text and topic are required.');
      if (input.basis !== undefined && input.basis !== 'observed' && input.basis !== 'inferred') return fail('basis must be observed or inferred.');
      return {
        kind: 'remember',
        origin: input.basis === 'inferred' ? 'inferred' : 'observed',
        draft: {
          text: str(input.text),
          topic: str(input.topic),
          validFrom: str(input.valid_from) || null,
          validUntil: str(input.valid_until) || null,
          replaces: str(input.replaces) || null,
        },
      };
    case 'recall_memories': {
      const asOf = str(input.as_of) || null;
      if (asOf !== null && !isMemoryDay(asOf)) return fail('as_of must be a real calendar day in YYYY-MM-DD format.');
      const limit = typeof input.limit === 'number' && Number.isFinite(input.limit)
        ? Math.max(1, Math.min(MAX_MEMORY_RESULTS, Math.floor(input.limit)))
        : 6;
      return { kind: 'recall', query: str(input.query), asOf, includeHistory: input.include_history === true, limit };
    }
    case 'forget':
      return str(input.id) ? { kind: 'forget', id: str(input.id) } : fail('id is required.');
    case 'resolve_conflict':
      return str(input.keep_id) ? { kind: 'resolveConflict', id: str(input.keep_id) } : fail('keep_id is required.');
    case 'read_note':
    case 'delete_note':
      return str(input.name)
        ? { kind: 'note', request: { op: call.name === 'read_note' ? 'read' : 'remove', name: str(input.name) } }
        : fail('name is required.');
    case 'write_note':
      if (!str(input.name) || !str(input.content)) return fail('name and content are required.');
      if (looksSecret(str(input.content))) return fail('Passwords, keys and other secrets are never written to the notebook.');
      return { kind: 'note', request: { op: 'write', name: str(input.name), content: str(input.content) } };
    case 'start_focus': {
      const node = find(input.node_id);
      if (!node) return missing(input.node_id);
      return isTimeable(node.type) ? { kind: 'focus', nodeId: node.id, title: node.title } : fail(`A ${node.type} cannot be timed.`);
    }
    case 'add_todo': {
      const project = find(input.project_id);
      if (!project) return missing(input.project_id);
      if (project.type !== 'project') return fail(`“${project.title}” is a ${project.type}, not a project.`);
      const title = str(input.title);
      if (!title) return fail('title is required.');
      return { kind: 'change', change: { kind: 'todo', projectId: project.id, projectTitle: project.title, title, areas: project.areas } };
    }
    case 'add_project_steps': {
      const project = find(input.project_id);
      if (!project) return missing(input.project_id);
      if (project.type !== 'project') return fail(`“${project.title}” is a ${project.type}, not a project.`);
      const supplied = strings(input.titles);
      const titles = supplied ? [...new Set(supplied.filter(Boolean))] : [];
      if (titles.length === 0 || titles.length > 12) return fail('titles must contain one to twelve distinct non-empty steps.');
      return {
        kind: 'change',
        change: {
          kind: 'todos',
          projectId: project.id,
          projectTitle: project.title,
          areas: project.areas,
          titles,
          nextAction: str(input.next_action),
        },
      };
    }
    case 'log_health': {
      const meta = HEALTH_KINDS.find(({ kind }) => kind === input.what);
      if (!meta) return fail(`what must be one of: ${HEALTH_KINDS.map(({ kind }) => kind).join(', ')}.`);
      const value = input.value;
      const [low, high] = [Math.min(...meta.choices), meta.kind === 'sleep' ? 16 : meta.kind === 'water' ? 8 : Math.max(...meta.choices)];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < (meta.kind === 'sleep' || meta.kind === 'water' ? 0 : low) || value > high) {
        return fail(`${meta.kind} must be a number in ${meta.unit}, up to ${String(high)}.`);
      }
      const date = dueDate(input.date);
      if (date === null) return fail(BAD_DATE);
      return { kind: 'change', change: { kind: 'log', what: meta.kind, value, unit: meta.unit, date: date || today() } };
    }
    case 'fetch_page':
      return str(input.url) ? { kind: 'page', url: str(input.url) } : fail('url is required.');
    case 'open_in_app': {
      const route = str(input.route);
      if (str(input.node_id)) return find(input.node_id) ? { kind: 'open', nodeId: str(input.node_id) } : missing(input.node_id);
      return ROUTES.includes(route) ? { kind: 'open', route } : fail(`route must be one of: ${ROUTES.join(' ')}.`);
    }
    case 'create_capture': {
      const body = str(input.text);
      if (!body) return fail('text is required.');
      return { kind: 'change', change: { kind: 'capture', text: body, ...(str(input.url) ? { url: str(input.url) } : {}) } };
    }
    case 'create_node':
      return createNode(input, snapshot);
    case 'update_node': {
      const node = find(input.id);
      return node ? updateNode(input, node) : missing(input.id);
    }
    case 'link_nodes': {
      const from = find(input.from);
      const to = find(input.to);
      if (!from) return missing(input.from);
      if (!to) return missing(input.to);
      const rel = EDGE_RELS.find((candidate) => candidate === input.rel);
      if (!rel) return fail(`rel must be one of: ${EDGE_RELS.join(', ')}.`);
      if (from.id === to.id) return fail('A node cannot be linked to itself.');
      return { kind: 'change', change: { kind: 'link', from: from.id, to: to.id, rel, ...(str(input.note) ? { note: str(input.note) } : {}) } };
    }
    case 'bulk_tag_nodes': {
      const supplied = strings(input.ids);
      const ids = supplied ? [...new Set(supplied.filter(Boolean))] : [];
      if (ids.length === 0 || ids.length > 25) return fail('ids must contain one to 25 existing nodes.');
      const selected = ids.map((id) => find(id));
      if (selected.some((node) => !node)) return fail('Every bulk-tag id must come from search_nodes.');
      const nodes = selected as BrainNode[];
      const tag = str(input.tag).toLowerCase();
      if (!tag || tag.length > 50) return fail('a tag of up to 50 characters is required.');
      const remove = input.remove === true;
      if (nodes.every((node) => node.tags.includes(tag) !== remove)) {
        return fail(`Every selected node ${remove ? 'already lacks' : 'already has'} #${tag}.`);
      }
      return { kind: 'change', change: { kind: 'bulkTag', ids, titles: nodes.map((node) => node.title), tag, remove } };
    }
    case 'update_sharing': {
      const node = find(input.id);
      if (!node) return missing(input.id);
      if (node.type !== 'project' && node.type !== 'note') return fail('Only projects and notes have direct sharing controls.');
      const personId = str(input.person_id);
      const person = (snapshot.members ?? []).find((member) => member.id === personId && member.active !== false);
      if (!person) return fail('person_id must be an active collaborator from inspect_sharing.');
      const roles = { no_access: null, can_view: 'view', can_edit: 'edit' } as const;
      if (!(str(input.role) in roles)) return fail('role must be no_access, can_view or can_edit.');
      const role = roles[str(input.role) as keyof typeof roles];
      const previous = node.shares?.[personId] ?? null;
      if (role === previous) return fail(`${person.username} already has that access.`);
      return {
        kind: 'change',
        change: { kind: 'share', id: node.id, title: node.title, personId, role, previous },
      };
    }
    case 'tick_habit': {
      const habit = find(input.id);
      if (!habit) return missing(input.id);
      if (habit.type !== 'habit') return fail(`“${habit.title}” is a ${habit.type}, not a habit.`);
      const date = str(input.date) || today();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail('date must be YYYY-MM-DD.');
      return { kind: 'change', change: { kind: 'tick', habit, date } };
    }
    case 'untick_habit': {
      const habit = find(input.id);
      if (!habit) return missing(input.id);
      const date = dueDate(input.date);
      if (date === null) return fail(BAD_DATE);
      const day = date || today();
      if (!isTicked(indexTicks(snapshot.events), habit.id, day)) return fail(`“${habit.title}” is not ticked for ${day}.`);
      return { kind: 'change', change: { kind: 'untick', habit, date: day } };
    }
    case 'archive_node': {
      const node = find(input.id);
      return node ? { kind: 'change', change: { kind: 'archive', id: node.id, title: node.title } } : missing(input.id);
    }
    case 'list_cli_agents':
      return { kind: 'listCliAgents' };
    case 'list_orchestration_runs':
      return { kind: 'listOrchRuns' };
    case 'inspect_orchestration_run': {
      const runId = str(input.run_id);
      return runId ? { kind: 'inspectOrchRun', runId } : fail('inspect_orchestration_run needs run_id.');
    }
    case 'propose_orchestration_run': {
      const objective = str(input.objective);
      if (!objective) return fail('propose_orchestration_run needs objective.');
      if (!Array.isArray(input.tasks) || input.tasks.length === 0 || input.tasks.length > 20) {
        return fail('propose_orchestration_run needs 1 to 20 tasks.');
      }
      const validAgents = ['kimi', 'claude', 'antigravity', 'codex', 'gemini', 'opencode'] as const;
      const validEfforts = ['default', 'low', 'medium', 'high'] as const;
      const validModes: readonly OrchWorktreeMode[] = ['none', 'current', 'new-branch'];
      const tasks: OrchTaskSpecInput[] = [];
      for (const raw of input.tasks) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('Each task must be an object.');
        const item = raw as Record<string, unknown>;
        const title = str(item.title);
        const spec = str(item.spec);
        const agentId = validAgents.find((a) => a === item.agent_id);
        if (!title || !spec || !agentId) return fail('Each task needs title, spec, and a valid agent_id.');
        const id = str(item.id);
        const model = str(item.model);
        const effort = validEfforts.find((e) => e === item.effort);
        const deps = strings(item.deps);
        const mode = validModes.find((m) => m === item.worktree_mode) ?? 'none';
        tasks.push({
          title, spec, agentId, worktreeMode: mode,
          ...(id ? { id } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(deps && deps.length > 0 ? { deps } : {}),
        });
      }
      const repoPath = str(input.repo_path);
      return {
        kind: 'change',
        change: {
          kind: 'orchestrate',
          input: { objective, tasks, ...(repoPath ? { repoPath } : {}) },
        },
      };
    }
    default: {
      const registered = runRegisteredAssistantTool(call.name, input, snapshot, allowPrivate);
      if (registered) return registered;
      return fail(`There is no tool named ${call.name}.`);
    }
  }
}
