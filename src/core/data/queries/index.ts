/**
 * Every read of Firestore lives here (CLAUDE.md §Data). Components call the hooks;
 * nothing else imports `firebase/firestore`.
 *
 * Reads are live: each hook opens an onSnapshot and pushes into the TanStack
 * Query cache, so the cache is a view of the listener rather than a poll. With
 * persistent local cache on, the first emission comes from disk — offline, this
 * is the whole app.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  collectionGroup,
  doc,
  getDoc,
  onSnapshot,
  onSnapshotsInSync,
  orderBy,
  query,
  where,
  type QueryConstraint,
  type QuerySnapshot,
} from 'firebase/firestore';
import type { ZodType } from 'zod';

import { auth } from '@/core/data/firebase';
import {
  clearForeignNodes,
  col,
  COLLECTIONS,
  db,
  docRef,
  ownerOfSpace,
  setForeignNodes,
  spaceOf,
  type CollectionName,
} from '@/core/data/firestore';
import { log } from '@/core/utils/log';
import {
  captureSchema,
  cloudNotebookSchema,
  edgeSchema,
  eventSchema,
  memberSchema,
  nodeSchema,
} from '@/core/data/schema';
import type { BrainNode, NodeType } from '@/types/node';
import type { SharedNotebook } from '@/types/notebook';
import type { BrainEvent, Capture } from '@/types/event';
import type { Edge } from '@/types/edge';
import { shareListener } from '@/core/data/queries/sharedListener';

export const keys = {
  nodes: (filter?: string) => ['nodes', filter ?? 'all'] as const,
  node: (id: string) => ['node', id] as const,
  edges: () => ['edges'] as const,
  events: (range?: string) => ['events', range ?? 'all'] as const,
  captures: (filter?: string) => ['captures', filter ?? 'all'] as const,
  shared: () => ['shared-nodes'] as const,
};

/** Validate every document; log and skip the malformed rather than crash the
 *  view (CLAUDE.md §Data). */
function parseAll<T>(snap: QuerySnapshot, schema: ZodType, name: string): T[] {
  const out: T[] = [];
  for (const doc of snap.docs) {
    const result = schema.safeParse({ id: doc.id, ...doc.data() });
    if (result.success) out.push(result.data as T);
    else log.badDoc(name, doc.id, result.error.issues);
  }
  return out;
}

export interface LiveResult<T> {
  data: T[];
  /** False until the first snapshot lands — the skeleton condition.
   *  TanStack's `isLoading` cannot serve here: the cache is seeded with an
   *  empty array so views never see undefined, which makes isLoading false
   *  from the first render. Hydration is a property of the listener, so the
   *  listener is what reports it. */
  hydrated: boolean;
  error: Error | null;
}

/**
 * Subscribe once per query key and mirror the stream into the query cache.
 * The query function itself never fetches — it resolves from whatever the
 * listener has last written, so a remount does not re-download.
 */
function useLiveCollection<T>(
  key: QueryKey,
  name: CollectionName,
  schema: ZodType,
  constraints: QueryConstraint[],
  enabled = true,
): LiveResult<T> {
  const qc = useQueryClient();
  const fingerprint = JSON.stringify(key);
  // Which key last emitted, rather than a boolean reset inside the effect:
  // changing the query re-derives `hydrated` to false with no extra render.
  const [settled, setSettled] = useState<{ key: string; error: Error | null } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    return shareListener(
      qc,
      fingerprint,
      (notify) =>
        onSnapshot(
          query(col(name), ...constraints),
          (snap) => {
            qc.setQueryData(key, parseAll<T>(snap, schema, name));
            notify({ error: null });
          },
          (err: Error) => {
            log.error(`listener failed on ${name}`, err);
            notify({ error: err });
          },
        ),
      (state) => {
        setSettled({ key: fingerprint, error: state.error });
      },
    );
    // constraints are rebuilt every render; the fingerprint is the real identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint, enabled, qc]);

  const query$ = useQuery<T[]>({
    queryKey: key,
    queryFn: () => Promise.resolve([]),
    enabled,
    staleTime: Infinity, // the listener is the source of freshness
    initialData: [] as T[],
  });

  const hydrated = settled?.key === fingerprint;
  return { data: query$.data, hydrated, error: hydrated ? settled.error : null };
}

/**
 * The one signal that "Synced" is allowed to mean anything: Firestore has
 * applied, and flushed, everything in the local write queue. Fires again after
 * every queued write finishes its round trip, so the badge settles back to
 * "synced" on its own. Never fires offline — the badge's navigator.onLine half
 * covers that.
 */
export function watchSynced(cb: () => void): () => void {
  return onSnapshotsInSync(db(), cb);
}

export function useNodes(opts: { type?: NodeType; includeArchived?: boolean } = {}) {
  const constraints: QueryConstraint[] = [];
  if (!opts.includeArchived) constraints.push(where('archived', '==', false));
  if (opts.type) constraints.push(where('type', '==', opts.type));
  constraints.push(orderBy('updatedAt', 'desc'));
  return useLiveCollection<BrainNode>(
    keys.nodes(`${opts.type ?? 'all'}:${opts.includeArchived ? 'inc' : 'live'}`),
    COLLECTIONS.nodes,
    nodeSchema,
    constraints,
  );
}

/**
 * One node, live, by id — the detail panel's read.
 *
 * Deliberately its own document listener rather than a lookup in the list
 * cache: the panel opens on archived nodes (which the list query filters out)
 * and on nodes reached from an edge that the current filter excludes. A single
 * document listener is one read, and offline it resolves from disk like any
 * other.
 */
export function useNode(id: string | null): {
  data: BrainNode | null;
  hydrated: boolean;
  error: Error | null;
} {
  const qc = useQueryClient();
  const [settled, setSettled] = useState<{ key: string; error: Error | null } | null>(null);

  useEffect(() => {
    if (!id) return;
    const unsub = onSnapshot(
      docRef(COLLECTIONS.nodes, id),
      (snap) => {
        if (!snap.exists()) {
          qc.setQueryData(keys.node(id), null);
        } else {
          const parsed = nodeSchema.safeParse({ id: snap.id, ...snap.data() });
          if (parsed.success) qc.setQueryData(keys.node(id), parsed.data);
          else {
            log.badDoc(COLLECTIONS.nodes, snap.id, parsed.error.issues);
            qc.setQueryData(keys.node(id), null);
          }
        }
        setSettled({ key: id, error: null });
      },
      (err: Error) => {
        log.error('listener failed on node', err);
        setSettled({ key: id, error: err });
      },
    );
    return unsub;
  }, [id, qc]);

  const query$ = useQuery<BrainNode | null>({
    queryKey: keys.node(id ?? '—'),
    queryFn: () => Promise.resolve(null),
    enabled: Boolean(id),
    staleTime: Infinity,
    initialData: null,
  });

  const hydrated = Boolean(id) && settled !== null && settled.key === id;
  return { data: query$.data, hydrated, error: hydrated ? settled.error : null };
}

export function useEdges() {
  return useLiveCollection<Edge>(keys.edges(), COLLECTIONS.edges, edgeSchema, []);
}

export function useEvents(opts: { since?: string } = {}) {
  const constraints: QueryConstraint[] = [];
  if (opts.since) constraints.push(where('date', '>=', opts.since));
  constraints.push(orderBy('date', 'desc'));
  return useLiveCollection<BrainEvent>(
    keys.events(opts.since),
    COLLECTIONS.events,
    eventSchema,
    constraints,
  );
}

export function useCaptures(opts: { untriagedOnly?: boolean } = {}) {
  const constraints: QueryConstraint[] = [];
  if (opts.untriagedOnly) constraints.push(where('triaged', '==', false));
  constraints.push(orderBy('createdAt', 'desc'));
  return useLiveCollection<Capture>(
    keys.captures(opts.untriagedOnly ? 'untriaged' : 'all'),
    COLLECTIONS.captures,
    captureSchema,
    constraints,
  );
}

/* ── Accounts and sharing (ADR 0007) ─────────────────────────────────────── */

export interface Member {
  /** The account's uid. */
  id: string;
  username: string;
  active: boolean;
}

/** Everyone with a Brain: the directory a share picks people from. */
export function useMembers() {
  return useLiveCollection<Member>(['members'], COLLECTIONS.members, memberSchema, []);
}

/** A node in someone else's space that they shared with this account. */
export type SharedNode = BrainNode & { ownerUid: string };

/**
 * Everything shared with this account, live, across every space. One
 * collection-group query: firestore.rules allow it because it asks only for
 * nodes whose `readers` name the caller.
 */
export function useSharedNodes(): LiveResult<SharedNode> {
  const qc = useQueryClient();
  const uid = auth().currentUser?.uid;
  const fingerprint = uid ? `shared-nodes:${uid}` : '';
  const [settled, setSettled] = useState<{ key: string; error: Error | null } | null>(null);

  useEffect(() => {
    if (!uid) return;
    return shareListener(
      qc,
      fingerprint,
      (notify) => {
        const unsub = onSnapshot(
          query(collectionGroup(db(), COLLECTIONS.nodes), where('readers', 'array-contains', uid)),
          (snap) => {
            const spaces = new Map<string, string>();
            for (const doc of snap.docs) {
              const parent = doc.ref.parent.parent;
              spaces.set(doc.id, parent ? `${parent.path}/` : '');
            }
            // Before the cache: a row that renders must already open the right document.
            setForeignNodes(spaces);
            qc.setQueryData(
              keys.shared(),
              parseAll<BrainNode>(snap, nodeSchema, 'shared nodes')
                .filter((node) => !node.archived)
                .map((node) => ({ ...node, ownerUid: ownerOfSpace(spaces.get(node.id) ?? '') })),
            );
            notify({ error: null });
          },
          (err: Error) => {
            log.error('listener failed on shared nodes', err);
            notify({ error: err });
          },
        );
        return () => {
          unsub();
          clearForeignNodes();
        };
      },
      (state) => {
        setSettled({ key: fingerprint, error: state.error });
      },
    );
  }, [fingerprint, qc, uid]);

  const query$ = useQuery<SharedNode[]>({
    queryKey: keys.shared(),
    queryFn: () => Promise.resolve([]),
    staleTime: Infinity,
    initialData: [] as SharedNode[],
  });
  const hydrated = Boolean(uid) && settled?.key === fingerprint;
  return { data: query$.data, hydrated, error: hydrated ? settled.error : null };
}

/**
 * This account's own notebooks, hydrated live via the shared collection listener.
 */
export function useOwnedNotebooks(): LiveResult<SharedNotebook> {
  const uid = auth().currentUser?.uid ?? '';
  const result = useLiveCollection<SharedNotebook>(
    ['owned-notebooks'],
    COLLECTIONS.notebooks,
    cloudNotebookSchema,
    [],
  );
  const data = useMemo(
    () => result.data.map((note) => ({ ...note, ownerUid: uid })),
    [result.data, uid],
  );
  return { ...result, data };
}

/** Cloud copies shared into this account, live across every owner's space. */
export function useSharedNotebooks(): LiveResult<SharedNotebook> {
  const qc = useQueryClient();
  const uid = auth().currentUser?.uid;
  const fingerprint = uid ? `shared-notebooks:${uid}` : '';
  const [settled, setSettled] = useState<{ key: string; error: Error | null } | null>(null);

  useEffect(() => {
    if (!uid) return;
    return shareListener(
      qc,
      fingerprint,
      (notify) =>
        onSnapshot(
          query(collectionGroup(db(), COLLECTIONS.notebooks), where('readers', 'array-contains', uid)),
          (snap) => {
            const spaces = new Map<string, string>();
            for (const document of snap.docs)
              spaces.set(document.id, document.ref.parent.parent?.path ?? '');
            qc.setQueryData(
              ['shared-notebooks'],
              parseAll<SharedNotebook>(snap, cloudNotebookSchema, 'shared notebooks').map((note) => ({
                ...note,
                ownerUid: ownerOfSpace(spaces.get(note.id) ?? ''),
              })),
            );
            notify({ error: null });
          },
          (error: Error) => {
            log.error('listener failed on shared notebooks', error);
            notify({ error });
          },
        ),
      (state) => {
        setSettled({ key: fingerprint, error: state.error });
      },
    );
  }, [fingerprint, qc, uid]);

  const query$ = useQuery<SharedNotebook[]>({
    queryKey: ['shared-notebooks'],
    queryFn: () => Promise.resolve([]),
    staleTime: Infinity,
    initialData: [] as SharedNotebook[],
  });
  const hydrated = Boolean(uid) && settled?.key === fingerprint;
  return { data: query$.data, hydrated, error: hydrated ? settled.error : null };
}

/** Re-read a cloud copy immediately before synchronising a local draft. */
export async function readCloudNotebook(ownerUid: string, id: string): Promise<SharedNotebook> {
  const snap = await getDoc(doc(db(), `${spaceOf(ownerUid)}notebooks/${id}`));
  const parsed = cloudNotebookSchema.safeParse({ id: snap.id, ...snap.data() });
  if (!snap.exists() || !parsed.success)
    throw new Error('This notebook is no longer shared with you.');
  return { ...parsed.data, ownerUid } as SharedNotebook;
}

export function watchShareable(cb: (nodes: BrainNode[], edges: Edge[]) => void): () => void {
  let nodes: BrainNode[] | null = null;
  let edges: Edge[] | null = null;
  const confirmed = (snap: QuerySnapshot) =>
    !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
  const emit = () => {
    if (nodes && edges) cb(nodes, edges);
  };
  const failed = (err: Error) => {
    log.error('listener failed on sharing', err);
  };
  const offNodes = onSnapshot(
    col(COLLECTIONS.nodes),
    { includeMetadataChanges: true },
    (snap) => {
      nodes = confirmed(snap) ? parseAll<BrainNode>(snap, nodeSchema, COLLECTIONS.nodes) : null;
      emit();
    },
    failed,
  );
  const offEdges = onSnapshot(
    col(COLLECTIONS.edges),
    { includeMetadataChanges: true },
    (snap) => {
      edges = confirmed(snap) ? parseAll<Edge>(snap, edgeSchema, COLLECTIONS.edges) : null;
      emit();
    },
    failed,
  );
  return () => {
    offNodes();
    offEdges();
  };
}
