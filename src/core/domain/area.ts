/**
 * The area deep-dive (memory/reports/delivery-history.md Phase 7).
 *
 * An area is the one dimension carried by colour throughout the app, so the
 * question this answers is the one the colour keeps raising: what is actually
 * in `research`, is it moving, and what does it touch.
 *
 * Kept out of `review.ts` because the shapes differ — a review is bounded by a
 * period, a deep-dive is bounded by an area and looks across all of time.
 */
import { differenceInCalendarDays, startOfWeek, subDays } from 'date-fns';

import { findStalled, isActive, isDone } from '@/core/domain/review';
import { isoDay } from '@/core/domain/events';
import { toDate } from '@/core/utils/dates';
import type { AreaId, BrainNode } from '@/types/node';
import type { BrainEvent } from '@/types/event';
import type { Edge } from '@/types/edge';

/** How far back the trend looks. Twelve weeks is a quarter — long enough to
 *  show a change of direction, short enough that it is still about now. */
export const TREND_WEEKS = 12;

export interface AreaBucket {
  /** Monday of the week, 'YYYY-MM-DD'. */
  week: string;
  /** Events plus node edits attributable to this area. */
  count: number;
}

export interface Neighbour {
  area: AreaId;
  /** Nodes carrying both areas, plus nodes linked across the boundary. */
  shared: number;
  /** How they touch, in the order a person would say it. */
  via: string;
}

export interface AreaReview {
  area: AreaId;
  nodes: BrainNode[];
  active: BrainNode[];
  done: BrainNode[];
  stalled: { node: BrainNode; days: number }[];
  /** Not started and not finished — the pile that quietly grows. */
  waiting: BrainNode[];
  events: BrainEvent[];
  trend: AreaBucket[];
  neighbours: Neighbour[];
  /** Days since anything at all happened here. `null` when nothing ever has. */
  quietFor: number | null;
}

export function reviewArea(
  area: AreaId,
  allNodes: readonly BrainNode[],
  allEvents: readonly BrainEvent[],
  edges: readonly Edge[],
  now = new Date(),
): AreaReview {
  const nodes = allNodes.filter((n) => n.areas.includes(area) && !n.archived);
  const ids = new Set(nodes.map((n) => n.id));
  const events = allEvents.filter((e) => e.areas.includes(area) || (e.nodeId && ids.has(e.nodeId)));

  const done = nodes.filter(isDone);
  const active = nodes.filter(isActive);
  const waiting = nodes.filter((n) => !isDone(n) && !isActive(n));

  return {
    area,
    nodes,
    active,
    done,
    waiting,
    stalled: findStalled(nodes, allEvents, now),
    events,
    trend: trend(nodes, events, now),
    neighbours: neighbours(area, nodes, ids, allNodes, edges),
    quietFor: quietFor(nodes, events, now),
  };
}

/** Weekly activity, oldest first, with empty weeks present as zeroes — a gap a
 *  line skips over is exactly the gap worth seeing. */
function trend(
  nodes: readonly BrainNode[],
  events: readonly BrainEvent[],
  now: Date,
): AreaBucket[] {
  const buckets = new Map<string, number>();
  for (let i = TREND_WEEKS - 1; i >= 0; i--) {
    buckets.set(isoDay(startOfWeek(subDays(now, i * 7), { weekStartsOn: 1 })), 0);
  }

  const bump = (day: Date | null): void => {
    if (!day) return;
    const key = isoDay(startOfWeek(day, { weekStartsOn: 1 }));
    const seen = buckets.get(key);
    if (seen !== undefined) buckets.set(key, seen + 1);
  };

  for (const e of events) bump(toDate(e.date));
  for (const n of nodes) bump(toDate(n.updatedAt));

  return [...buckets].map(([week, count]) => ({ week, count }));
}

/**
 * Which areas this one actually touches, and how.
 *
 * Two ways count: a node tagged with both areas, and an edge crossing from a
 * node here to a node there. Both are real adjacency; listing them separately
 * would make the reader do the addition.
 */
/** Nodes tagged with each area other than `area`, counted by that other area. */
function taggedCounts(nodes: readonly BrainNode[], area: AreaId): Map<AreaId, number> {
  const tagged = new Map<AreaId, number>();
  for (const n of nodes) {
    for (const other of n.areas) {
      if (other !== area) tagged.set(other, (tagged.get(other) ?? 0) + 1);
    }
  }
  return tagged;
}

/**
 * Edges crossing from a node in `ids` to a node outside it, counted by the far
 * node's areas. The far end has to be outside this area for the edge to cross
 * anything — counting an edge between two `career` nodes as `career → admin`
 * because one of them is also tagged admin claimed a boundary that is not
 * there; it read as 46 crossings out of 49 edges in total.
 */
function linkedCounts(
  edges: readonly Edge[],
  ids: ReadonlySet<string>,
  byId: ReadonlyMap<string, BrainNode>,
  area: AreaId,
): Map<AreaId, number> {
  const linked = new Map<AreaId, number>();
  for (const edge of edges) {
    const far = ids.has(edge.from) ? edge.to : ids.has(edge.to) ? edge.from : null;
    if (far === null || ids.has(far)) continue;
    for (const other of byId.get(far)?.areas ?? []) {
      if (other !== area) linked.set(other, (linked.get(other) ?? 0) + 1);
    }
  }
  return linked;
}

function describeNeighbour(area: AreaId, tagged: number, linked: number): Neighbour {
  const parts: string[] = [];
  if (tagged > 0) parts.push(`${String(tagged)} tagged both`);
  if (linked > 0) parts.push(`${String(linked)} linked`);
  return { area, shared: tagged + linked, via: parts.join(', ') };
}

function neighbours(
  area: AreaId,
  nodes: readonly BrainNode[],
  ids: ReadonlySet<string>,
  allNodes: readonly BrainNode[],
  edges: readonly Edge[],
): Neighbour[] {
  const byId = new Map(allNodes.map((n) => [n.id, n]));
  const tagged = taggedCounts(nodes, area);
  const linked = linkedCounts(edges, ids, byId, area);

  const all = new Set([...tagged.keys(), ...linked.keys()]);
  return [...all]
    .map((other) => describeNeighbour(other, tagged.get(other) ?? 0, linked.get(other) ?? 0))
    .sort((a, b) => b.shared - a.shared);
}

function quietFor(
  nodes: readonly BrainNode[],
  events: readonly BrainEvent[],
  now: Date,
): number | null {
  let latest = 0;
  for (const n of nodes) latest = Math.max(latest, toDate(n.updatedAt)?.getTime() ?? 0);
  for (const e of events) latest = Math.max(latest, toDate(e.date)?.getTime() ?? 0);
  return latest === 0 ? null : differenceInCalendarDays(now, new Date(latest));
}
