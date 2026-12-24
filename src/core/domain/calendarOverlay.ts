import { format } from 'date-fns';
import { AREA_COLOR } from '@/core/domain/areas';
import { slotHours } from '@/core/domain/slots';
import { toDate, toIsoDate } from '@/core/utils/dates';
import type { BrainEvent } from '@/types/event';
import type { AreaId, BrainNode, NodeType } from '@/types/node';

export type CalendarOverlayKind = 'task' | 'deadline' | 'milestone' | 'ritual' | 'session';

export interface BrainCalendarItem {
  id: string;
  nodeId?: string;
  nodeType?: NodeType;
  kind: CalendarOverlayKind;
  title: string;
  date: string;
  allDay: boolean;
  startTime?: string;
  endTime?: string;
  startIso: string;
  endIso: string;
  area: AreaId;
  colorToken: string;
  status?: string;
  completed: boolean;
  slot?: string;
  durationMinutes?: number;
}

export interface OverlayFilter {
  tasks?: boolean;
  deadlines?: boolean;
  milestones?: boolean;
  rituals?: boolean;
  sessions?: boolean;
  includeCompleted?: boolean;
}

export interface CalendarDay {
  iso: string;
  /** 0 is Monday, as in the weekly plan. */
  weekday: number;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function localDay(iso: string): Date | null {
  const match = ISO_DATE_RE.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null;
}

function rangeDay(input: Date | string): string {
  if (input instanceof Date) return toIsoDate(input);
  if (ISO_DATE_RE.test(input)) return localDay(input) ? input : '';
  return toIsoDate(input);
}

/** Local calendar days in `[startIso, endIso)`, anchored at noon across DST changes. */
export function enumerateCalendarDays(startIso: string, endIso: string): CalendarDay[] {
  const cursor = localDay(startIso);
  const end = localDay(endIso);
  if (!cursor || !end || cursor.getTime() >= end.getTime()) return [];

  const days: CalendarDay[] = [];
  while (cursor.getTime() < end.getTime()) {
    days.push({ iso: format(cursor, 'yyyy-MM-dd'), weekday: (cursor.getDay() + 6) % 7 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** When a weekly plan block runs: its own times, or else the hours its slot names. */
function ritualHours(node: BrainNode): { start: number; end: number } | null {
  const { blockStart, blockEnd, slot } = node.fields;
  const time = (value: unknown): number | null =>
    typeof value === 'string' && TIME_HM_RE.test(value.trim()) ? minutesOf(value.trim()) : null;
  const start = time(blockStart);
  if (start === null) return typeof slot === 'string' ? slotHours(slot) : null;
  const end = time(blockEnd) ?? start + 60;
  return { start, end: end > start ? end : end + 24 * 60 };
}

function nextDay(iso: string): string {
  const date = localDay(iso);
  if (!date) throw new Error(`Invalid projected calendar day: ${iso}`);
  date.setDate(date.getDate() + 1);
  return format(date, 'yyyy-MM-dd');
}

function isCompletedNode(node: BrainNode): boolean {
  if (node.completedAt) return true;
  if (node.type === 'application') return node.status === 'submitted' || node.status === 'decided';
  return node.status === 'done' || node.status === 'dropped' || node.status === 'shipped';
}

function primaryArea(node: BrainNode): AreaId {
  return node.areas[0] ?? 'admin';
}

interface NodeProjection {
  node: BrainNode;
  kind: 'task' | 'deadline' | 'milestone';
  date: string;
}

function datedProjection(node: BrainNode, filter: OverlayFilter): NodeProjection | null {
  if (node.type === 'task' && filter.tasks !== false && node.dueAt) {
    const date = toIsoDate(node.dueAt);
    return date ? { node, kind: 'task', date } : null;
  }
  if (node.type === 'application' && filter.deadlines !== false) {
    const value = node.fields.deadline;
    const date = typeof value === 'string' && localDay(value) ? value : null;
    return date ? { node, kind: 'deadline', date } : null;
  }
  if (node.type === 'project' && filter.milestones !== false) {
    const value = node.fields.targetAt;
    const date = typeof value === 'string' && localDay(value) ? value : null;
    return date ? { node, kind: 'milestone', date } : null;
  }
  return null;
}

/** Project live Brain nodes and focus sessions onto a half-open local date range. */
export function projectCalendarOverlay(
  nodes: readonly BrainNode[],
  range: { start: Date | string; end: Date | string },
  options: { events?: readonly BrainEvent[]; filter?: OverlayFilter } = {},
): BrainCalendarItem[] {
  const startIso = rangeDay(range.start);
  const endIso = rangeDay(range.end);
  if (!startIso || !endIso || startIso >= endIso) return [];

  const filter = options.filter ?? {};
  const includeCompleted = filter.includeCompleted ?? false;
  const items: BrainCalendarItem[] = [];
  const days = filter.rituals === false ? [] : enumerateCalendarDays(startIso, endIso);
  const nodesById = new Map(nodes.map((node) => [node.id, node]));

  for (const node of nodes) {
    if (node.archived) continue;
    const completed = isCompletedNode(node);
    const projection = datedProjection(node, filter);
    if (projection && projection.date >= startIso && projection.date < endIso && (includeCompleted || !completed)) {
      items.push({
        id: `${projection.kind}:${node.id}:${projection.date}`,
        nodeId: node.id,
        nodeType: node.type,
        kind: projection.kind,
        title: node.title,
        date: projection.date,
        allDay: true,
        startIso: projection.date,
        endIso: projection.date,
        area: primaryArea(node),
        colorToken: AREA_COLOR[primaryArea(node)],
        ...(node.status ? { status: node.status } : {}),
        completed,
      });
    }

    if (node.type !== 'ritual' || filter.rituals === false) continue;
    const rawDay = node.fields.day;
    if (typeof rawDay !== 'number' || !Number.isInteger(rawDay) || rawDay < 0 || rawDay > 6) continue;
    const hours = ritualHours(node);
    const slot = typeof node.fields.slot === 'string' && node.fields.slot.trim()
      ? node.fields.slot.trim()
      : undefined;

    for (const day of days) {
      if (day.weekday !== rawDay) continue;
      const endDate = hours && hours.end >= 24 * 60 ? nextDay(day.iso) : day.iso;
      items.push({
        id: `ritual:${node.id}:${day.iso}`,
        nodeId: node.id,
        nodeType: node.type,
        kind: 'ritual',
        title: node.title,
        date: day.iso,
        allDay: !hours,
        ...(hours ? { startTime: clock(hours.start), endTime: clock(hours.end) } : {}),
        startIso: hours ? `${day.iso}T${clock(hours.start)}:00` : day.iso,
        endIso: hours ? `${endDate}T${clock(hours.end)}:00` : day.iso,
        area: primaryArea(node),
        colorToken: AREA_COLOR[primaryArea(node)],
        ...(slot ? { slot } : {}),
        completed: false,
      });
    }
  }

  if (filter.sessions !== false) {
    for (const event of options.events ?? []) {
      if (event.kind !== 'session' || event.date < startIso || event.date >= endIso) continue;
      const linkedNode = event.nodeId ? nodesById.get(event.nodeId) : undefined;
      if (linkedNode?.archived) continue;
      const at = toDate(event.at);
      const minutes = typeof event.value === 'number' && event.value > 0 ? Math.round(event.value) : undefined;
      const end = at && minutes ? new Date(at.getTime() + minutes * 60_000) : null;
      const area = linkedNode ? primaryArea(linkedNode) : event.areas[0] ?? 'craft';
      items.push({
        id: `session:${event.id}`,
        ...(event.nodeId ? { nodeId: event.nodeId } : {}),
        ...(linkedNode ? { nodeType: linkedNode.type } : {}),
        kind: 'session',
        title: linkedNode?.title ?? (event.note?.trim() || 'Focus session'),
        date: event.date,
        allDay: !at,
        ...(at ? { startTime: format(at, 'HH:mm') } : {}),
        ...(end ? { endTime: format(end, 'HH:mm') } : {}),
        startIso: at ? format(at, "yyyy-MM-dd'T'HH:mm:ss") : event.date,
        endIso: end ? format(end, "yyyy-MM-dd'T'HH:mm:ss") : event.date,
        area,
        colorToken: AREA_COLOR[area],
        completed: true,
        ...(minutes !== undefined ? { durationMinutes: minutes } : {}),
      });
    }
  }

  return items.sort((a, b) =>
    a.date.localeCompare(b.date) ||
    Number(b.allDay) - Number(a.allDay) ||
    a.startIso.localeCompare(b.startIso) ||
    a.title.localeCompare(b.title),
  );
}

export function getUnscheduledTasks(nodes: readonly BrainNode[]): BrainNode[] {
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return nodes
    .filter((node) =>
      node.type === 'task' &&
      !node.archived &&
      !node.dueAt &&
      !node.completedAt &&
      node.status !== 'done' &&
      node.status !== 'dropped',
    )
    .sort((a, b) => {
      const aRank = a.priority ? rank[a.priority] : 3;
      const bRank = b.priority ? rank[b.priority] : 3;
      return aRank - bRank || a.title.localeCompare(b.title);
    });
}
