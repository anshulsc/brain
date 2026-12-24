/**
 * The graph model: nodes and edges turned into something drawable, plus the
 * two questions the graph exists to answer — what is this connected to, and
 * what *should* be connected that is not.
 *
 * Pure functions over arrays, no React and no canvas. The renderer consumes
 * this; so does the detail panel's "suggested" list, which is why it lives in
 * lib rather than inside the graph feature.
 */
import type { Edge, EdgeRel } from '@/types/edge';
import type { AreaId, BrainNode, NodeType } from '@/types/node';

export type GraphSourceNode = BrainNode & { ownerUid?: string };
export type GraphSharing = 'incoming' | 'outgoing';

export const graphNodeId = (node: Pick<GraphSourceNode, 'id' | 'ownerUid'>): string =>
  node.ownerUid ? `${node.ownerUid}:${node.id}` : node.id;

export function sharingEdges(nodes: readonly GraphSourceNode[]): Edge[] {
  return nodes.flatMap((node) => {
    if (!node.ownerUid || !node.sharedVia) return [];
    return [{
      id: `shared:${graphNodeId(node)}:${node.sharedVia}`,
      from: graphNodeId(node),
      to: graphNodeId({ id: node.sharedVia, ownerUid: node.ownerUid }),
      rel: 'about',
      weight: 1,
      confidence: 'explicit',
      createdAt: node.createdAt,
    }];
  });
}

export interface GraphNode {
  id: string;
  title: string;
  type: NodeType;
  area: AreaId;
  areas: AreaId[];
  sharing?: GraphSharing;
  shareCount?: number;
  documentId?: string;
  ownerUid?: string;
  degree: number;
  /** Simulation state. d3-force mutates these in place, so the renderer works
   *  from copies (the layout worker owns another set) and the model itself is
   *  never written. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx?: number | null;
  fy?: number | null;
}

export interface GraphEdge {
  id: string;
  source: string | GraphNode;
  target: string | GraphNode;
  rel: EdgeRel;
  inferred: boolean;
}

export interface GraphModel {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** id → the ids one hop away, both directions. */
  neighbours: Map<string, Set<string>>;
  /** Nodes with no edge at all. The orphan list. */
  orphans: GraphNode[];
}

/**
 * Starting positions on a sunflower spiral — d3's own initial layout.
 *
 * It matters that this is not (0,0) for everyone: coincident nodes have no
 * direction to repel along, so the first second of the simulation is spent
 * untangling a single point. It matters that it is not random either, because
 * the layout would then differ every time the same graph is opened.
 */
function phyllotaxis(i: number): [number, number] {
  const radius = 12 * Math.sqrt(0.5 + i);
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

/**
 * Build the drawable graph.
 *
 * Edges whose endpoints are not both present are dropped rather than drawn to
 * nowhere — that happens whenever a filter hides one end, and every time it
 * happens the alternative is a line into empty space.
 */
export function buildGraph(nodes: readonly GraphSourceNode[], edges: readonly Edge[]): GraphModel {
  const byId = new Set(nodes.map(graphNodeId));
  const neighbours = new Map<string, Set<string>>();
  for (const n of nodes) neighbours.set(graphNodeId(n), new Set());

  const graphEdges: GraphEdge[] = [];
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    graphEdges.push({
      id: e.id,
      source: e.from,
      target: e.to,
      rel: e.rel,
      inferred: e.confidence === 'inferred',
    });
    neighbours.get(e.from)?.add(e.to);
    neighbours.get(e.to)?.add(e.from);
  }

  const graphNodes: GraphNode[] = nodes.map((n, i) => {
    const [x, y] = phyllotaxis(i);
    const id = graphNodeId(n);
    const sharing: GraphSharing | undefined = n.ownerUid
      ? 'incoming'
      : (n.readers?.length ?? 0) > 0 ? 'outgoing' : undefined;
    return {
      id,
      title: n.title,
      type: n.type,
      ...(sharing ? { sharing, shareCount: n.readers?.length ?? 0 } : {}),
      ...(n.ownerUid ? { documentId: n.id, ownerUid: n.ownerUid } : {}),
      // Base area pigment; the graph renderer applies its shared-node override.
      area: n.areas[0] ?? 'admin',
      areas: n.areas,
      degree: neighbours.get(id)?.size ?? 0,
      x,
      y,
      vx: 0,
      vy: 0,
    };
  });

  return {
    nodes: graphNodes,
    edges: graphEdges,
    neighbours,
    orphans: graphNodes.filter((n) => n.degree === 0),
  };
}

/* ── Suggestions ───────────────────────────────────────────────────────────
   The graph is only worth having if things end up in it, and the honest truth
   about a manual link is that it never gets made. So the app proposes: for any
   node, the handful of others that share something concrete with it and are
   not already linked.

   Deliberately not embeddings or similarity scoring (ROADMAP "later, maybe").
   These are facts already in the data — a shared tag, the same institution,
   the same author — so every suggestion can state its own reason, and a reason
   the owner can read is a suggestion he can reject in one glance. */

export interface Suggestion {
  node: BrainNode;
  /** Shown verbatim next to the row. */
  reason: string;
  score: number;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : undefined;

const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()) : [];

interface SignalMatch {
  reason: string;
  score: number;
}

const institutionOf = (n: BrainNode): string | undefined =>
  str(n.fields.institution) ?? str(n.fields.university);

const topicOf = (n: BrainNode): string | undefined =>
  str(n.fields.topic) ?? str(n.fields.researchArea) ?? str(n.fields.subject);

function authorsOf(n: BrainNode): Set<string> {
  const primary = str(n.fields.author);
  return new Set([...list(n.fields.authors), ...(primary ? [primary] : [])]);
}

/** Same institution/university field, verbatim. */
function matchInstitution(myInstitution: string | undefined, other: BrainNode): SignalMatch | null {
  if (!myInstitution || institutionOf(other) !== myInstitution) return null;
  return { reason: `both at ${String(other.fields.institution ?? other.fields.university)}`, score: 5 };
}

/** Same topic/researchArea/subject field, verbatim. */
function matchTopic(myTopic: string | undefined, other: BrainNode): SignalMatch | null {
  if (!myTopic || topicOf(other) !== myTopic) return null;
  return { reason: 'same topic', score: 4 };
}

/** Any name in common between the two nodes' author fields. */
function matchAuthor(myAuthors: ReadonlySet<string>, other: BrainNode): SignalMatch | null {
  const sharedAuthor = [...list(other.fields.authors), str(other.fields.author) ?? ''].find(
    (a) => a && myAuthors.has(a),
  );
  return sharedAuthor ? { reason: 'same author', score: 4 } : null;
}

/** Any tag in common, worth more the more they share. */
function matchTags(myTags: ReadonlySet<string>, other: BrainNode): SignalMatch | null {
  const sharedTags = other.tags.filter((t) => myTags.has(t.toLowerCase()));
  if (sharedTags.length === 0) return null;
  const reason =
    sharedTags.length === 1 ? `#${sharedTags[0] ?? ''}` : `${String(sharedTags.length)} shared tags`;
  return { reason, score: 2 * sharedTags.length };
}

export function suggestLinks(
  node: BrainNode,
  all: BrainNode[],
  linked: ReadonlySet<string>,
  limit = 5,
): Suggestion[] {
  const myTags = new Set(node.tags.map((t) => t.toLowerCase()));
  const myAreas = new Set(node.areas);
  const myInstitution = institutionOf(node);
  const myTopic = topicOf(node);
  const myAuthors = authorsOf(node);

  const out: Suggestion[] = [];

  for (const other of all) {
    if (other.id === node.id || linked.has(other.id) || other.archived) continue;

    const matches = [
      matchInstitution(myInstitution, other),
      matchTopic(myTopic, other),
      matchAuthor(myAuthors, other),
      matchTags(myTags, other),
    ].filter((m): m is SignalMatch => m !== null);

    let score = matches.reduce((sum, m) => sum + m.score, 0);

    // Area alone is far too broad to suggest on — a third of the database
    // shares an area. It only breaks ties between things already related.
    if (score > 0 && other.areas.some((a) => myAreas.has(a))) score += 1;

    if (score > 0 && matches[0]) {
      out.push({ node: other, reason: matches.map((m) => m.reason).join(' · '), score });
    }
  }

  return out.sort((a, b) => b.score - a.score || a.node.title.localeCompare(b.node.title)).slice(0, limit);
}

/**
 * The default relation for a link between two types. A person and an
 * application are `advises`; a paper and a person are `authored_by`. Picking a
 * relation is a real decision, but nine times in ten it is this one, and the
 * picker still lets it be overruled.
 */
export function defaultRel(from: NodeType, to: NodeType): EdgeRel {
  const pair = `${from}>${to}`;
  const table: Record<string, EdgeRel> = {
    'person>application': 'advises',
    'application>document': 'requires',
    'application>person': 'advises',
    'paper>person': 'authored_by',
    'task>project': 'part_of',
    'task>task': 'blocks',
    'paper>paper': 'cites',
    'note>project': 'about',
    'link>idea': 'sparked',
    'book>idea': 'sparked',
  };
  return table[pair] ?? 'relates_to';
}
