/**
 * The garden model — the same nodes the graph draws, grown as trees.
 *
 * One tree per life area, every node a fruit on a branch tip. Where a fruit
 * sits is not decoration: tips are ordered by prominence (low and thick first,
 * thin and outermost last) and nodes are hung on them oldest first, so a tree's
 * silhouette *is* its history. The first paper of the PhD sits near the trunk;
 * this morning's capture is on a twig. A thin area is a sprig, a worked one is
 * a canopy, and that comparison is legible across the room — which is the one
 * thing the graph cannot show, because the graph has no ground.
 *
 * Pure geometry over an array of nodes. No React, no canvas, no Firestore.
 * World coordinates only, ground at y = 0 and growth into negative y, so the
 * renderer fits these bounds to whatever viewport it has and a window resize
 * never regrows the garden. Everything is seeded off the area id, so a tree
 * keeps its shape between reloads and a new node in `research` does not
 * rearrange `health`.
 */
import { toDate } from '@/core/utils/dates';
import { AREA_IDS, type AreaId, type BrainNode, type NodeType } from '@/types/node';

export interface Fruit {
  id: string;
  title: string;
  type: NodeType;
  area: AreaId;
  tags: string[];
  degree: number;
  /** createdAt in ms. Also the moment it appears under the scrubber. */
  at: number;
  x: number;
  y: number;
  r: number;
}

export interface Branch {
  x1: number;
  y1: number;
  /** Quadratic control point. A branch that bows reads as grown; a straight
   *  line between two points reads as drawn. */
  cx: number;
  cy: number;
  x2: number;
  y2: number;
  width: number;
  depth: number;
  /** Index of the parent branch in the same array, -1 for the trunk. Always
   *  lower than the branch's own index — the tree is pushed depth-first. */
  parent: number;
  /** The earliest fruit anywhere above this branch: nothing here existed
   *  before that date, which is what lets the scrubber grow the wood too. */
  at: number;
}

export interface Leaf {
  x: number;
  y: number;
  r: number;
  at: number;
}

export interface Plot {
  area: AreaId;
  /** Where the trunk meets the ground, after packing. */
  x: number;
  /** Which terrace it stands on. Ground level for this tree. */
  y: number;
  branches: Branch[];
  fruit: Fruit[];
  leaves: Leaf[];
  /** The tree's own lifespan — first and last fruit. */
  from: number;
  to: number;
}

/** A terrace: one ground line, and how far along it the trees reach. */
export interface Row {
  y: number;
  from: number;
  to: number;
}

export interface GardenModel {
  plots: Plot[];
  rows: Row[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** The span the scrubber runs over. */
  range: { from: number; to: number };
  total: number;
}

/* ── Determinism ──────────────────────────────────────────────────────────
   A garden that reshuffles on every visit is a screensaver, not a place. Both
   the seed and the growth are pure functions of the area id and its node
   count, so the same data draws the same tree on any machine, forever. */

function seedFrom(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── Growth ───────────────────────────────────────────────────────────── */

interface Tip {
  x: number;
  y: number;
  depth: number;
  size: number;
  /** Index of the branch this tip terminates. */
  branch: number;
}

const FRUIT_MIN = 2.6;
const FRUIT_MAX = 9;

/** Sized by degree, square-rooted so a hub of thirty does not dwarf the rest —
 *  the same rule the graph uses, so a node is the same size in both. */
export function fruitRadius(degree: number): number {
  return Math.min(FRUIT_MAX, FRUIT_MIN + Math.sqrt(Math.max(0, degree)) * 1.9);
}

/**
 * One recursive L-system tree, base at the origin, growing up.
 *
 * `maxDepth` is a cap rather than the shape: branches also stop early at a
 * fixed chance, which is what puts tips at four or five different depths
 * instead of one flat canopy of identical twigs.
 */
function growTree(rand: () => number, count: number, maxDepth: number): {
  branches: Branch[];
  tips: Tip[];
} {
  const branches: Branch[] = [];
  const tips: Tip[] = [];

  // Both scale with the square root of the count: a hundred nodes should read
  // as clearly bigger than ten, but not ten times taller than the viewport.
  const stem = 30 + Math.sqrt(count) * 14;
  const trunk = 1.3 + Math.sqrt(count) * 0.5;
  const spread = 0.34 + rand() * 0.16;

  const grow = (
    x: number,
    y: number,
    angle: number,
    len: number,
    depth: number,
    width: number,
    parent: number,
  ): void => {
    const x2 = x + Math.sin(angle) * len;
    const y2 = y - Math.cos(angle) * len;
    // Perpendicular to the direction of travel: the branch bows sideways.
    const bow = (rand() - 0.5) * len * 0.3;
    const index = branches.length;
    branches.push({
      x1: x,
      y1: y,
      cx: (x + x2) / 2 + Math.cos(angle) * bow,
      cy: (y + y2) / 2 + Math.sin(angle) * bow,
      x2,
      y2,
      width,
      depth,
      parent,
      at: Infinity,
    });

    if (depth >= maxDepth || len < 7 || (depth >= 2 && rand() > 0.78)) {
      tips.push({ x: x2, y: y2, depth, size: Math.max(1.6, 4.4 - depth * 0.5), branch: index });
      return;
    }

    const forks = depth < 2 ? (rand() < 0.45 ? 3 : 2) : rand() < 0.68 ? 2 : 1;
    for (let i = 0; i < forks; i++) {
      const lean =
        forks === 1
          ? (rand() - 0.5) * 0.5
          : (i / (forks - 1) - 0.5) * 2 * spread * (0.7 + rand() * 0.6);
      grow(
        x2,
        y2,
        angle + lean + (rand() - 0.5) * 0.18,
        len * (0.68 + rand() * 0.12),
        depth + 1,
        width * 0.66,
        index,
      );
    }
  };

  grow(0, 0, (rand() - 0.5) * 0.16, stem, 0, trunk, -1);
  return { branches, tips };
}

/**
 * The smallest tree with somewhere to hang every node.
 *
 * Smallest matters. An over-grown tree is a scaffold of empty twigs, and empty
 * twigs are the enemy of both readings this view exists for: the canopy stops
 * being a measure of how much is in the area, and scrubbing backwards stops
 * un-growing anything, because a twig carrying nothing has no date to lose.
 * So the depth climbs from the bottom and stops the moment the tips outnumber
 * the nodes — never the other way round.
 */
function treeFor(area: AreaId, count: number): { branches: Branch[]; tips: Tip[] } {
  let tree = growTree(mulberry32(seedFrom(area)), count, 3);
  for (let depth = 4; tree.tips.length < count && depth <= 11; depth++) {
    tree = growTree(mulberry32(seedFrom(area)), count, depth);
  }
  return tree;
}

/* ── The plot ─────────────────────────────────────────────────────────── */

/**
 * Hang each fruit on its tip, oldest-first over the prominence order, plus a
 * scatter of leaves around every tip that took one.
 *
 * Past the first pass over `byProminence` every tip carries a second (third,
 * …) fruit, offset around it in a ring — a cluster, not an overlap. Only ever
 * reached by a very full area.
 */
function placeFruit(
  sorted: readonly { node: BrainNode; at: number }[],
  byProminence: readonly Tip[],
  branches: Branch[],
  area: AreaId,
  rand: () => number,
): { fruit: Fruit[]; leaves: Leaf[] } {
  const fruit: Fruit[] = [];
  const leaves: Leaf[] = [];

  sorted.forEach((item, i) => {
    const tip = byProminence[i % Math.max(1, byProminence.length)];
    if (!tip) return;
    const ring = Math.floor(i / Math.max(1, byProminence.length));
    const spin = rand() * Math.PI * 2;
    const push = ring === 0 ? 0 : 5 + ring * 4;
    const { node, at } = item;
    fruit.push({
      id: node.id,
      title: node.title,
      type: node.type,
      area,
      tags: node.tags,
      degree: node.degree ?? 0,
      at,
      x: tip.x + Math.cos(spin) * push,
      y: tip.y + Math.sin(spin) * push,
      r: fruitRadius(node.degree ?? 0),
    });

    const branch = branches[tip.branch];
    if (branch && at < branch.at) branch.at = at;

    for (let l = 0; l < 1 + Math.floor(rand() * 3); l++) {
      const angle = rand() * Math.PI * 2;
      const radius = 5 + rand() * 11;
      leaves.push({
        x: tip.x + Math.cos(angle) * radius,
        y: tip.y + Math.sin(angle) * radius,
        r: 0.5 + rand() * 1.1,
        at,
      });
    }
  });

  return { fruit, leaves };
}

/**
 * A branch is never older than the earliest thing above it. Children are
 * pushed after their parent, so one reverse pass carries every date down.
 * What is left afterwards carries no fruit at all — decoration. It sprouts
 * with its parent, resolvable forwards because a parent's index is always
 * lower than its own.
 */
function settleBranchDates(branches: Branch[], fallback: number): void {
  for (let i = branches.length - 1; i >= 0; i--) {
    const b = branches[i];
    if (!b || b.parent < 0) continue;
    const parent = branches[b.parent];
    if (parent && b.at < parent.at) parent.at = b.at;
  }
  for (const b of branches) {
    if (Number.isFinite(b.at)) continue;
    const parent = b.parent >= 0 ? branches[b.parent] : undefined;
    b.at = parent && Number.isFinite(parent.at) ? parent.at : fallback;
  }
}

function buildPlot(area: AreaId, items: { node: BrainNode; at: number }[]): Plot {
  const sorted = [...items].sort((a, b) => a.at - b.at || a.node.id.localeCompare(b.node.id));
  const { branches, tips } = treeFor(area, sorted.length);
  const rand = mulberry32(seedFrom(`${area}:fruit`));

  // Prominence order: shallow before deep, thick before thin. Paired with the
  // oldest-first sort above, the garden grows outward in time.
  //
  // Within one depth the order is scattered rather than left-to-right, because
  // left-to-right fills one side of the canopy solid and leaves the other side
  // bare wood — the tree ends up looking wind-blown rather than grown.
  const scatter = mulberry32(seedFrom(`${area}:scatter`));
  const jitter = new Map(tips.map((tip) => [tip, scatter()]));
  const byProminence = [...tips].sort(
    (a, b) => a.depth - b.depth || (jitter.get(a) ?? 0) - (jitter.get(b) ?? 0),
  );

  const { fruit, leaves } = placeFruit(sorted, byProminence, branches, area, rand);

  const from = sorted[0]?.at ?? 0;
  const to = sorted[sorted.length - 1]?.at ?? from;
  settleBranchDates(branches, from);

  return { area, x: 0, y: 0, branches, fruit, leaves, from, to };
}

/* ── Packing ──────────────────────────────────────────────────────────── */

function extentOf(plot: Plot): { left: number; right: number; top: number } {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  const see = (x: number, y: number) => {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
  };
  for (const b of plot.branches) {
    see(b.x1, b.y1);
    see(b.x2, b.y2);
    see(b.cx, b.cy);
  }
  for (const f of plot.fruit) {
    see(f.x - f.r, f.y - f.r);
    see(f.x + f.r, f.y + f.r);
  }
  for (const l of plot.leaves) see(l.x, l.y);
  // An empty plot never reaches here (areas with no nodes get no tree), but a
  // reduction over Infinity would poison the whole garden's bounds if it did.
  if (!Number.isFinite(left)) return { left: 0, right: 0, top: 0 };
  return { left, right, top };
}

/**
 * Trees that share tags stand closer together.
 *
 * The row order is fixed (AREA_IDS, so the garden is the same walk every time)
 * but the gaps are not, and a reader picks up "these two are about the same
 * thing" from spacing long before they read a label. Density pushes back —
 * two full canopies need air between them or the eye reads one shrub.
 */
function gapBetween(a: Plot, b: Plot): number {
  const tags = new Set(a.fruit.flatMap((f) => f.tags.map((t) => t.toLowerCase())));
  let shared = 0;
  for (const f of b.fruit) {
    for (const t of f.tags) {
      if (tags.has(t.toLowerCase())) shared++;
    }
  }
  const density = Math.max(a.fruit.length, b.fruit.length);
  return Math.max(18, Math.min(96, 34 - Math.min(shared, 6) * 3 + Math.sqrt(density) * 3));
}

function shift(plot: Plot, dx: number, dy: number): void {
  plot.x += dx;
  plot.y += dy;
  for (const b of plot.branches) {
    b.x1 += dx;
    b.y1 += dy;
    b.cx += dx;
    b.cy += dy;
    b.x2 += dx;
    b.y2 += dy;
  }
  for (const f of plot.fruit) {
    f.x += dx;
    f.y += dy;
  }
  for (const l of plot.leaves) {
    l.x += dx;
    l.y += dy;
  }
}

/* ── Terracing ─────────────────────────────────────────────────────────────
   Ten trees in one row is a 6:1 strip, and a 6:1 strip inside a 16:9 window
   fits at a scale where a node is one pixel. So the garden is terraced: rows
   of ground, each with its own line.

   There are only ever ten life areas, so the wrap is not guessed at — every
   way of cutting the row into at most four terraces is laid out and measured,
   and the one closest to screen-shaped wins. A heuristic wrap width left the
   last terrace half empty; this cannot, because a ragged layout is a wider
   layout and the score sees that directly. */

const ROW_GAP = 54;
const TARGET_ASPECT = 2.1;
const MAX_ROWS = 4;

interface Layout {
  /** Plot index → where it ends up. */
  place: { dx: number; dy: number }[];
  rows: Row[];
  width: number;
  height: number;
}

type Extent = { left: number; right: number; top: number };

/** Every way of cutting `n` items into 1…MAX_ROWS contiguous runs. At n = 10
 *  that is 130 candidates — cheap enough to be exhaustive, which is the whole
 *  reason this can be exact rather than greedy. */
function terracings(n: number): number[][][] {
  const out: number[][][] = [];
  const walk = (start: number, rows: number[][]) => {
    if (start === n) {
      out.push(rows);
      return;
    }
    if (rows.length === MAX_ROWS) return;
    for (let end = start + 1; end <= n; end++) {
      const run: number[] = [];
      for (let i = start; i < end; i++) run.push(i);
      walk(end, [...rows, run]);
    }
  };
  walk(0, []);
  return out;
}

/**
 * Put every tree on the ground, terraced as given.
 *
 * A terrace's ground line sits below the one above it by that terrace's *own*
 * height plus a gap — trees grow upward from their line, so it is the lower
 * row's canopy that has to clear the upper row's ground, not the other way
 * round. Backwards, and a tall tree grows through the terrace above it.
 */
function layOut(
  plots: readonly Plot[],
  extents: readonly Extent[],
  gaps: readonly number[],
  terrace: readonly number[][],
): Layout {
  const place: { dx: number; dy: number }[] = plots.map(() => ({ dx: 0, dy: 0 }));
  const rows: Row[] = [];
  const heightOf = (members: readonly number[]) =>
    members.reduce((n, i) => Math.max(n, -(extents[i]?.top ?? 0)), 0);

  let ground = 0;
  let width = 0;

  terrace.forEach((members, r) => {
    if (r > 0) ground += ROW_GAP + heightOf(members);

    let x = 0;
    for (const i of members) {
      const ext = extents[i];
      if (!ext) continue;
      place[i] = { dx: x - ext.left, dy: ground };
      x += ext.right - ext.left + (gaps[i] ?? 0);
    }
    // The trailing gap belongs to a neighbour that is no longer beside it.
    const last = members[members.length - 1];
    const end = x - (last !== undefined ? (gaps[last] ?? 0) : 0);
    rows.push({ y: ground, from: 0, to: end });
    if (end > width) width = end;
  });

  return { place, rows, width, height: ground + heightOf(terrace[0] ?? []) };
}

/* ── Entry point ──────────────────────────────────────────────────────── */

/**
 * Grow the whole garden.
 *
 * Nodes are grouped by their first area, the same rule the graph uses to pick
 * a node's colour, so a node is the same pigment in both places. Undated nodes
 * are not dropped — they are treated as having always been there, because a
 * missing `createdAt` is a migration artefact and hiding a real node behind
 * one would be a lie about what the garden contains.
 */
/** Every node's timestamp, plus the earliest one seen (now, if none were dated). */
function nodeTimes(nodes: readonly BrainNode[]): { times: Map<string, number>; earliest: number } {
  const times = new Map<string, number>();
  let earliest = Infinity;
  for (const n of nodes) {
    const at = toDate(n.createdAt)?.getTime() ?? toDate(n.updatedAt)?.getTime();
    if (at === undefined || !Number.isFinite(at)) continue;
    times.set(n.id, at);
    if (at < earliest) earliest = at;
  }
  return { times, earliest: Number.isFinite(earliest) ? earliest : Date.now() };
}

/** Nodes bucketed by their first area — undated ones fall back to `earliest`. */
function groupByArea(
  nodes: readonly BrainNode[],
  times: ReadonlyMap<string, number>,
  earliest: number,
): Map<AreaId, { node: BrainNode; at: number }[]> {
  const grouped = new Map<AreaId, { node: BrainNode; at: number }[]>();
  for (const n of nodes) {
    const area = n.areas[0] ?? 'admin';
    const list = grouped.get(area) ?? [];
    list.push({ node: n, at: times.get(n.id) ?? earliest });
    grouped.set(area, list);
  }
  return grouped;
}

function buildPlots(grouped: ReadonlyMap<AreaId, { node: BrainNode; at: number }[]>): Plot[] {
  const plots: Plot[] = [];
  for (const area of AREA_IDS) {
    const items = grouped.get(area);
    if (items && items.length > 0) plots.push(buildPlot(area, items));
  }
  return plots;
}

/**
 * Try each plausible number of terraces and keep the one whose silhouette is
 * closest to a screen. Four is the ceiling: past that the eye stops reading
 * it as a landscape and starts reading it as a list.
 */
function bestTerracing(plots: readonly Plot[], extents: readonly Extent[], gaps: readonly number[]): Layout | null {
  let best: Layout | null = null;
  let bestScore = Infinity;
  for (const terrace of terracings(plots.length)) {
    const candidate = layOut(plots, extents, gaps, terrace);
    const aspect = candidate.width / Math.max(1, candidate.height);
    // Two things are wrong with a layout, and the bounding box only sees one:
    // shape, scored as log distance so 4× too wide and 4× too tall are equally
    // bad — and raggedness, because a short terrace beside a long one reads as
    // a mistake even when the box around them both is the right shape.
    const mean = candidate.rows.reduce((n, r) => n + r.to, 0) / candidate.rows.length;
    const ragged = 1 - mean / Math.max(1, candidate.width);
    const score = Math.abs(Math.log(aspect / TARGET_ASPECT)) + ragged * 1.6;
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/** The bounding box of every plot's own extent, ground-relative. */
function gardenBounds(plots: readonly Plot[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const plot of plots) {
    const ext = extentOf(plot);
    if (ext.left < minX) minX = ext.left;
    if (ext.right > maxX) maxX = ext.right;
    if (ext.top < minY) minY = ext.top;
    if (plot.y > maxY) maxY = plot.y;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Grow the whole garden.
 *
 * Nodes are grouped by their first area, the same rule the graph uses to pick
 * a node's colour, so a node is the same pigment in both places. Undated nodes
 * are not dropped — they are treated as having always been there, because a
 * missing `createdAt` is a migration artefact and hiding a real node behind
 * one would be a lie about what the garden contains.
 */
export function buildGarden(nodes: readonly BrainNode[]): GardenModel {
  const { times, earliest } = nodeTimes(nodes);
  const plots = buildPlots(groupByArea(nodes, times, earliest));

  const extents = plots.map(extentOf);
  const gaps = plots.map((plot, i) => {
    const next = plots[i + 1];
    return next ? gapBetween(plot, next) : 0;
  });
  const best = bestTerracing(plots, extents, gaps);

  plots.forEach((plot, i) => {
    const at = best?.place[i];
    if (at) shift(plot, at.dx, at.dy);
  });

  const { minX, maxX, minY, maxY } = gardenBounds(plots);

  const dates = plots.flatMap((p) => [p.from, p.to]);
  const from = dates.length ? Math.min(...dates) : earliest;
  const to = dates.length ? Math.max(...dates) : earliest;

  return {
    plots,
    rows: best?.rows ?? [],
    // A margin all round, so fit-to-view never crops a fruit at the edge.
    bounds: { minX: minX - 24, maxX: maxX + 24, minY: minY - 24, maxY: maxY + 26 },
    range: { from, to: Math.max(to, from + 1) },
    total: plots.reduce((n, p) => n + p.fruit.length, 0),
  };
}
