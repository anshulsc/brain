/**
 * Daily Auto-Journal synthesis engine (FEAT-16).
 *
 * Pure TypeScript synthesis for deterministic `daily_YYYY-MM-DD` journal notes.
 * Summarizes checked habits, timed focus sessions, completed tasks, health
 * metrics, and touched nodes using `[[wikilinks]]`, while preserving any
 * handwritten prose via guarded HTML comment markers.
 */
import { HEALTH_KINDS, indexTicks, isDue, isTicked, valueFor } from '@/core/domain/events';
import { duration } from '@/core/state/session';
import { toIsoDate } from '@/core/utils/dates';
import type { BrainEvent } from '@/types/event';
import type { AreaId, BrainNode } from '@/types/node';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const DAILY_SUMMARY_START = '<!-- brain:daily-summary:start -->';
export const DAILY_SUMMARY_END = '<!-- brain:daily-summary:end -->';

/** Deterministic document ID preventing duplicate daily notes across tabs/offline sync. */
export function dailyNoteId(date: string): string {
  const clean = date.trim();
  const [year, month, day] = clean.split('-').map(Number);
  const parsed = new Date(year ?? 0, (month ?? 1) - 1, day ?? 1, 12);
  if (
    !ISO_DATE_RE.test(clean) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== (month ?? 0) - 1 ||
    parsed.getDate() !== day
  ) {
    throw new Error(`Invalid daily note date "${date}" — expected YYYY-MM-DD`);
  }
  return `daily_${clean}`;
}

export interface DailyNoteStats {
  habitsDone: number;
  habitsDue: number;
  focusMinutes: number;
  tasksCompleted: number;
  nodesTouched: number;
}

export interface DailyNoteDraft {
  id: string;
  type: 'note';
  title: string;
  areas: AreaId[];
  tags: string[];
  summary: string;
  /** The dynamic summary block wrapped in markers (safe to re-merge on refresh). */
  generatedSection: string;
  /** Full initial note body (generated summary + handwritten journal prompt). */
  body: string;
  stats: DailyNoteStats;
}

function parseLocalDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1, 12, 0, 0, 0);
}

/**
 * Synthesize a deterministic daily journal draft for `date` (`YYYY-MM-DD`) from
 * live Brain nodes and events.
 */
export function synthesizeDailyNote(input: {
  date: string;
  nodes: readonly BrainNode[];
  events: readonly BrainEvent[];
}): DailyNoteDraft {
  const { date, nodes, events } = input;
  const id = dailyNoteId(date);
  const localDate = parseLocalDate(date);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const tickIndex = indexTicks(events);

  // 1. Habits due & ticked today
  const dueHabits = nodes
    .filter((n) => n.type === 'habit' && !n.archived && isDue(n, localDate))
    .sort((a, b) => a.title.localeCompare(b.title));
  const checkedHabits = dueHabits.filter((h) => isTicked(tickIndex, h.id, date));

  // 2. Focus sessions logged on `date`
  const sessionMinutesByNode = new Map<string, { title: string; minutes: number }>();
  let focusMinutes = 0;
  for (const ev of events) {
    if (ev.kind !== 'session' || ev.date !== date) continue;
    const mins = typeof ev.value === 'number' && ev.value > 0 ? Math.round(ev.value) : 0;
    if (mins <= 0) continue;
    focusMinutes += mins;
    const key = ev.nodeId ?? '__unlinked__';
    const node = ev.nodeId ? byId.get(ev.nodeId) : undefined;
    const title = node?.title ?? (ev.note?.trim() || 'General focus');
    const prev = sessionMinutesByNode.get(key);
    sessionMinutesByNode.set(key, { title, minutes: (prev?.minutes ?? 0) + mins });
  }
  const sessionBreakdown = [...sessionMinutesByNode.entries()].sort(
    (a, b) => b[1].minutes - a[1].minutes || a[1].title.localeCompare(b[1].title),
  );

  // 3. Tasks completed on `date`
  const completedTasks = nodes
    .filter((n) => {
      if (n.type !== 'task' || n.archived || n.status !== 'done') return false;
      const doneDay = toIsoDate(n.completedAt) || toIsoDate(n.updatedAt);
      return doneDay === date;
    })
    .sort((a, b) => a.title.localeCompare(b.title));

  // 4. Nodes touched (created or updated) on `date`
  const completedTaskIds = new Set(completedTasks.map((t) => t.id));
  const touchedNodes = nodes
    .filter((n) => {
      if (n.archived || n.id === id || n.type === 'habit' || completedTaskIds.has(n.id)) {
        return false;
      }
      return toIsoDate(n.updatedAt) === date || toIsoDate(n.createdAt) === date;
    })
    .sort((a, b) => a.title.localeCompare(b.title));

  // 5. Health metrics logged on `date`
  const healthBits: string[] = [];
  for (const kindMeta of HEALTH_KINDS) {
    const val = valueFor(events, kindMeta.kind, date);
    if (val !== undefined) {
      healthBits.push(`${kindMeta.label}: ${kindMeta.format(val)}`);
    }
  }

  // Build deterministic Markdown summary block
  const lines: string[] = [DAILY_SUMMARY_START, `## Daily Snapshot — ${date}`, ''];

  const overviewBits: string[] = [];
  if (dueHabits.length > 0) {
    overviewBits.push(`Habits ${String(checkedHabits.length)}/${String(dueHabits.length)}`);
  }
  if (focusMinutes > 0) {
    overviewBits.push(`Focus ${duration(focusMinutes)}`);
  }
  if (completedTasks.length > 0) {
    overviewBits.push(`${String(completedTasks.length)} ${completedTasks.length === 1 ? 'task' : 'tasks'} done`);
  }
  if (touchedNodes.length > 0) {
    overviewBits.push(`${String(touchedNodes.length)} ${touchedNodes.length === 1 ? 'node' : 'nodes'} touched`);
  }

  const summary =
    overviewBits.length > 0
      ? overviewBits.join(' · ')
      : `Daily journal for ${date}`;

  lines.push(`> ${summary}`);
  if (healthBits.length > 0) {
    lines.push(`> Health: ${healthBits.join(' · ')}`);
  }

  if (dueHabits.length > 0) {
    lines.push('', '### Habits');
    for (const habit of dueHabits) {
      const mark = isTicked(tickIndex, habit.id, date) ? 'x' : ' ';
      lines.push(`- [${mark}] [[${habit.title}]]`);
    }
  }

  if (sessionBreakdown.length > 0) {
    lines.push('', `### Focus (${duration(focusMinutes)})`);
    for (const [key, item] of sessionBreakdown) {
      const label = key === '__unlinked__' ? item.title : `[[${item.title}]]`;
      lines.push(`- ${label} — ${duration(item.minutes)}`);
    }
  }

  if (completedTasks.length > 0) {
    lines.push('', '### Completed Tasks');
    for (const task of completedTasks) {
      lines.push(`- [x] [[${task.title}]]`);
    }
  }

  if (touchedNodes.length > 0) {
    lines.push('', '### Touched Today');
    for (const n of touchedNodes) {
      lines.push(`- [[${n.title}]] (${n.type})`);
    }
  }

  lines.push(DAILY_SUMMARY_END);
  const generatedSection = lines.join('\n');

  const body = `${generatedSection}\n\n## Journal\n\n`;

  // Collect touched areas with `self` first so daily notes always belong to Self.
  const areaSet = new Set<AreaId>(['self']);
  for (const n of [...completedTasks, ...touchedNodes]) {
    for (const a of n.areas) areaSet.add(a);
  }

  return {
    id,
    type: 'note',
    title: date,
    areas: [...areaSet],
    tags: ['daily'],
    summary,
    generatedSection,
    body,
    stats: {
      habitsDone: checkedHabits.length,
      habitsDue: dueHabits.length,
      focusMinutes,
      tasksCompleted: completedTasks.length,
      nodesTouched: touchedNodes.length,
    },
  };
}

/**
 * Refresh the dynamic summary block inside an existing daily note without
 * overwriting any handwritten journal prose outside the markers.
 */
export function mergeDailyNoteBody(
  existingBody: string | undefined,
  generatedSection: string,
): string {
  if (!existingBody || !existingBody.trim()) {
    return `${generatedSection}\n\n## Journal\n\n`;
  }
  const startIdx = existingBody.indexOf(DAILY_SUMMARY_START);
  const endIdx = existingBody.indexOf(DAILY_SUMMARY_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingBody.slice(0, startIdx);
    const after = existingBody.slice(endIdx + DAILY_SUMMARY_END.length);
    return `${before}${generatedSection}${after}`;
  }
  return `${generatedSection}\n\n${existingBody}`;
}
