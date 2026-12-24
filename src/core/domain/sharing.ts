/**
 * Who can see what (ADR 0007). Pure: no Firestore here.
 *
 * The owner of a node chooses `shares`, a role per person. Everything
 * firestore.rules and the "shared with me" query read is derived from that:
 * `readers` and `editors` on the node itself, and on every node directly linked
 * to a shared project. Linked notes inherit the project role; other linked node
 * types are view-only. Deriving it in one place keeps later links and unlinks
 * correct without every write path having to remember to restamp.
 */
import type { Edge } from '@/types/edge';
import type { BrainNode, NodeType, ShareRole } from '@/types/node';

/** The types that can be shared directly. A project carries its direct links. */
export const SHAREABLE: readonly NodeType[] = ['project', 'note'];
export const isShareable = (type: NodeType): boolean => SHAREABLE.includes(type);

export interface AccessPatch {
  id: string;
  /** `null` removes the field. */
  readers: string[] | null;
  editors: string[] | null;
  sharedVia: string | null;
}

export interface AccessWork {
  patches: AccessPatch[];
  /** Notes a collaborator added to a project, still waiting for their edge. */
  links: { note: string; project: string }[];
}

/** The projects each node directly touches, in either edge direction, plus a
 *  note link a collaborator has asked for. There is no transitive traversal. */
function projectsByNode(
  byId: ReadonlyMap<string, BrainNode>,
  edges: readonly Edge[],
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (node: string, project: string) => {
    if (node === project) return;
    const set = out.get(node) ?? new Set<string>();
    set.add(project);
    out.set(node, set);
  };
  for (const edge of edges) {
    if (byId.get(edge.from)?.type === 'project') add(edge.to, edge.from);
    if (byId.get(edge.to)?.type === 'project') add(edge.from, edge.to);
  }
  for (const node of byId.values()) {
    if (node.type === 'note' && node.pendingLink && byId.get(node.pendingLink)?.type === 'project')
      add(node.id, node.pendingLink);
  }
  return out;
}

const same = (a: readonly string[] | undefined, b: readonly string[]): boolean =>
  (a ?? []).length === b.length && b.every((value, index) => a?.[index] === value);

/**
 * What has to be written for the stored access to match what was chosen.
 * Empty when everything already agrees, which is the case on every snapshot
 * but the one right after a share or a link changes.
 *
 * `nodes` and `edges` must be complete for the caller's own space, and both
 * lists must be server-confirmed: run on a half-loaded cache this would read
 * "no edge yet" as "not in the project" and withdraw access that is still meant.
 */
export function accessWork(nodes: readonly BrainNode[], edges: readonly Edge[]): AccessWork {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const projects = projectsByNode(byId, edges);
  const linked = new Set(edges.flatMap((edge) => [`${edge.from}>${edge.to}`, `${edge.to}>${edge.from}`]));
  const work: AccessWork = { patches: [], links: [] };

  for (const node of nodes) {
    const roles = new Map<string, ShareRole>();
    const grant = (shares: Record<string, ShareRole> | undefined) => {
      for (const [uid, role] of Object.entries(shares ?? {}))
        if (role === 'edit' || !roles.has(uid)) roles.set(uid, role);
    };
    grant(node.shares);
    const via = [...(projects.get(node.id) ?? [])]
      .filter((id) => Object.keys(byId.get(id)?.shares ?? {}).length > 0)
      .sort();
    for (const id of via) {
      if (node.type === 'note') {
        grant(byId.get(id)?.shares);
        continue;
      }
      for (const uid of Object.keys(byId.get(id)?.shares ?? {})) {
        if (!roles.has(uid)) roles.set(uid, 'view');
      }
    }

    const readers = [...roles.keys()].sort();
    const editors = readers.filter((uid) => roles.get(uid) === 'edit');
    const sharedVia = via[0] ?? null;
    if (
      !same(node.readers, readers) ||
      !same(node.editors, editors) ||
      (node.sharedVia ?? null) !== sharedVia
    ) {
      work.patches.push({
        id: node.id,
        readers: readers.length ? readers : null,
        editors: editors.length ? editors : null,
        sharedVia,
      });
    }
    if (node.pendingLink && byId.has(node.pendingLink) && !linked.has(`${node.id}>${node.pendingLink}`))
      work.links.push({ note: node.id, project: node.pendingLink });
  }
  return work;
}

/** The role one account holds on a node that is not theirs. */
export function roleOf(node: BrainNode, uid: string): ShareRole | null {
  if (node.editors?.includes(uid)) return 'edit';
  return node.readers?.includes(uid) ? 'view' : null;
}
