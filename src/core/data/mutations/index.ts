/**
 * Every write to Firestore lives here (CLAUDE.md §Data).
 *
 * Writes are optimistic, which offline-first makes almost free: Firestore's
 * local cache applies the change immediately and the listener in lib/queries
 * echoes it back, so the UI updates with no network. A failure rolls the cache
 * back on its own; we surface it as a toast that names what failed.
 *
 * Deletion is soft — `archived: true`. Hard delete exists but is gated on a
 * confirm dialog that types the title back (CLAUDE.md §Data).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { nanoid } from 'nanoid';
import { string } from 'zod';

import { col, COLLECTIONS, db, docRef, foreignOwner, spaceOf } from '@/core/data/firestore';
import { log } from '@/core/utils/log';
import { createAccount } from '@/core/data/firebase';
import { FIELDS_BY_TYPE } from '@/core/data/schema';
import type { AccessWork } from '@/core/domain/sharing';
import { edgeId, type EdgeRel } from '@/types/edge';
import type { AreaId, BrainNode, NodeType } from '@/types/node';
import type { WritableKind } from '@/types/event';

export const newId = (): string => nanoid(12);

const nodeIdSchema = string()
  .min(1)
  .max(1500)
  .regex(/^(?!(?:\.|\.\.)$)[^/]+$/, 'expected a valid Firestore document id');

export function resolveNewNodeId(id?: string): string {
  return nodeIdSchema.parse(id ?? newId());
}

/** `fields` is an escape hatch, not a dumping ground: unknown keys are stripped
 *  on write against the type's schema (DATAMODEL.md §3). */
function stripFields(type: NodeType, fields: Record<string, unknown>): Record<string, unknown> {
  const schema = FIELDS_BY_TYPE[type];
  const result = schema.safeParse(fields);
  if (result.success) return result.data;
  log.warn(`dropped invalid fields on ${type}`, { issues: result.error.issues });
  return {};
}

export interface NewNode {
  id?: string;
  type: NodeType;
  title: string;
  areas: AreaId[];
  tags?: string[];
  summary?: string;
  body?: string;
  status?: string;
  url?: string;
  fields?: Record<string, unknown>;
}

/** The document a new node is written as — one shape for every way a node is born. */
function newNodeDoc(input: NewNode): Record<string, unknown> {
  return {
    type: input.type,
    title: input.title.trim(),
    areas: input.areas,
    tags: input.tags ?? [],
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.body ? { body: input.body } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.url ? { url: input.url } : {}),
    fields: stripFields(input.type, input.fields ?? {}),
    pinned: false,
    archived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export function useCreateNode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: NewNode): Promise<string> => {
      const id = resolveNewNodeId(input.id);
      await setDoc(docRef(COLLECTIONS.nodes, id), newNodeDoc(input));
      return id;
    },
    onError: (err) => { log.error('could not create node', err); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['nodes'] }),
  });
}

/**
 * A node born already attached to another — a to-do added inside its project.
 *
 * One batch, for two reasons. A task whose edge never landed would exist but
 * belong to nothing, invisible in the list it was typed into. And a batch applies
 * to the local cache at once, so the row appears immediately, offline included,
 * where two chained writes would wait for the server between them.
 */
export function useCreateLinkedNode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ node, to, rel }: { node: NewNode; to: string; rel: EdgeRel }): Promise<string> => {
      const id = resolveNewNodeId(node.id);
      const batch = writeBatch(db());
      batch.set(docRef(COLLECTIONS.nodes, id), newNodeDoc(node));
      batch.set(docRef(COLLECTIONS.edges, edgeId(id, rel, to)), {
        from: id,
        to,
        rel,
        weight: 1,
        confidence: 'explicit',
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      return id;
    },
    onError: (err) => { log.error('could not add linked node', err); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['nodes'] }),
  });
}

export async function createProjectSteps(input: {
  projectId: string;
  titles: readonly string[];
  areas: AreaId[];
  nextAction?: string;
}): Promise<string[]> {
  const batch = writeBatch(db());
  const ids = input.titles.map(() => newId());
  for (const [index, title] of input.titles.entries()) {
    const id = ids[index];
    if (!id) throw new Error('Missing generated task id.');
    batch.set(docRef(COLLECTIONS.nodes, id), newNodeDoc({
      type: 'task',
      title,
      areas: input.areas,
      status: 'todo',
    }));
    batch.set(docRef(COLLECTIONS.edges, edgeId(id, 'part_of', input.projectId)), {
      from: id,
      to: input.projectId,
      rel: 'part_of',
      weight: 1,
      confidence: 'explicit',
      createdAt: serverTimestamp(),
    });
  }
  if (input.nextAction) {
    batch.update(docRef(COLLECTIONS.nodes, input.projectId), {
      'fields.nextAction': input.nextAction,
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
  return ids;
}

/** The three editable timestamps. `createdAt`/`updatedAt` are the server's. */
export type NodeDateKey = 'startedAt' | 'dueAt' | 'completedAt';

/** Everything a form may set directly. The timestamps are excluded because a
 *  form holds a `Date`, not a Firestore `Timestamp`; they arrive via `dates`. */
export type NodePatch = Partial<
  Omit<BrainNode, 'id' | 'createdAt' | 'updatedAt' | NodeDateKey>
>;

export class NodeSaveConflictError extends Error {
  constructor() {
    super('Someone saved a newer version of this node.');
    this.name = 'NodeSaveConflictError';
  }
}

export function useUpdateNode() {
  return useMutation({
    mutationFn: async ({
      id,
      type,
      patch,
      dates,
      clear,
      expectedUpdatedAt,
    }: {
      id: string;
      type: NodeType;
      patch: NodePatch;
      /** The revision the draft began from. Required for another person's node. */
      expectedUpdatedAt?: Timestamp;
      /** Firestore converts a `Date` to a Timestamp on write. */
      dates?: Partial<Record<NodeDateKey, Date>>;
      /** Keys to remove from the document. Emptying a field has to *delete* it,
       *  not write `''`: `status: ''` would fail the per-type vocabulary and an
       *  empty `url` would render as a broken link. */
      clear?: readonly (keyof BrainNode)[];
    }): Promise<void> => {
      const clean: Record<string, unknown> = { ...patch, ...dates, updatedAt: serverTimestamp() };
      if (patch.fields) clean.fields = stripFields(type, patch.fields);
      for (const key of clear ?? []) clean[key] = deleteField();
      delete clean.id;
      delete clean.createdAt;
      const ref = docRef(COLLECTIONS.nodes, id);
      if (foreignOwner(id) === null) {
        await updateDoc(ref, clean);
        return;
      }
      if (expectedUpdatedAt === undefined) {
        throw new Error('A shared save needs the revision the draft started from.');
      }
      await runTransaction(db(), async (transaction) => {
        const current = await transaction.get(ref);
        const updatedAt: unknown = current.data()?.updatedAt as unknown;
        if (
          !current.exists() ||
          !(updatedAt instanceof Timestamp) ||
          !updatedAt.isEqual(expectedUpdatedAt)
        ) {
          throw new NodeSaveConflictError();
        }
        transaction.update(ref, clean);
      });
    },
    onError: (err) => { log.error('could not save changes', err); },
  });
}

/** The normal delete. Reversible, and the only one any list view offers. */
export function useArchiveNode() {
  return useMutation({
    mutationFn: async ({ id, archived }: { id: string; archived: boolean }): Promise<void> => {
      await updateDoc(docRef(COLLECTIONS.nodes, id), {
        archived,
        updatedAt: serverTimestamp(),
      });
    },
    onError: (err) => { log.error('could not archive', err); },
  });
}

/**
 * Irreversible. The caller must have confirmed by typing the title back.
 *
 * Takes the node's edges with it. Deleting only the node leaves every edge that
 * touched it pointing at nothing — invisible in the UI, because both the graph
 * and the edge list resolve edges through the node map and silently drop the
 * ones that do not resolve, but still there, still returned by every query, and
 * ready to resurrect as a phantom link if an id is ever reused. One real
 * deletion had already left one behind before this cleaned up after itself.
 *
 * Two queries because Firestore cannot OR across two fields, and a batch so the
 * node and its edges go in one atomic write rather than leaving a half-deleted
 * graph if the tab closes mid-way.
 */
export function useHardDeleteNode() {
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const edges = col(COLLECTIONS.edges);
      const [out, incoming] = await Promise.all([
        getDocs(query(edges, where('from', '==', id))),
        getDocs(query(edges, where('to', '==', id))),
      ]);

      const batch = writeBatch(db());
      const seen = new Set<string>();
      for (const snap of [...out.docs, ...incoming.docs]) {
        // A self-edge comes back from both queries; batching it twice throws.
        if (seen.has(snap.id)) continue;
        seen.add(snap.id);
        batch.delete(snap.ref);
      }
      batch.delete(docRef(COLLECTIONS.nodes, id));
      await batch.commit();
    },
    onError: (err) => { log.error('could not delete', err); },
  });
}

/** Symmetric relations are stored once and rendered both ways at read time —
 *  the mirror document is never written (DATAMODEL.md §4). */
export function useCreateEdge() {
  return useMutation({
    mutationFn: async (input: {
      from: string;
      to: string;
      rel: EdgeRel;
      note?: string;
    }): Promise<string> => {
      const id = edgeId(input.from, input.rel, input.to);
      await setDoc(
        docRef(COLLECTIONS.edges, id),
        {
          from: input.from,
          to: input.to,
          rel: input.rel,
          weight: 1,
          confidence: 'explicit',
          ...(input.note ? { note: input.note } : {}),
          createdAt: serverTimestamp(),
        },
        { merge: true },
      );
      return id;
    },
    onError: (err) => { log.error('could not link', err); },
  });
}

export function useDeleteEdge() {
  return useMutation({
    mutationFn: (id: string) => deleteDoc(docRef(COLLECTIONS.edges, id)),
    onError: (err) => { log.error('could not unlink', err); },
  });
}

/** The three-second inbox. Nothing but text is required — triage happens later
 *  (DATAMODEL.md §7). */
export function useCreateCapture() {
  return useMutation({
    mutationFn: async (input: { text: string; url?: string }): Promise<string> => {
      const id = newId();
      await setDoc(docRef(COLLECTIONS.captures, id), {
        text: input.text.trim(),
        ...(input.url ? { url: input.url } : {}),
        triaged: false,
        createdAt: serverTimestamp(),
      });
      return id;
    },
    onError: (err) => { log.error('could not save capture', err); },
  });
}

/**
 * Triage: one capture becomes one node, and the capture keeps a pointer back to
 * it rather than being deleted. The inbox is a log of what was thought, and the
 * node is what became of it — losing the first to write the second would throw
 * away the only record of how something entered the system.
 *
 * Both writes go in one batch so a capture can never be marked triaged without
 * its node existing.
 */
export function usePromoteCapture() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      captureId,
      node,
    }: {
      captureId: string;
      node: NewNode;
    }): Promise<string> => {
      const id = resolveNewNodeId(node.id);
      const batch = writeBatch(db());
      batch.set(docRef(COLLECTIONS.nodes, id), newNodeDoc(node));
      batch.update(docRef(COLLECTIONS.captures, captureId), {
        triaged: true,
        promotedToNodeId: id,
      });
      await batch.commit();
      return id;
    },
    onError: (err) => { log.error('could not promote capture', err); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['nodes'] }),
  });
}

/** Triaged without becoming anything — read and let go. Reversible. */
export function useSetCaptureTriaged() {
  return useMutation({
    mutationFn: ({ id, triaged }: { id: string; triaged: boolean }) =>
      updateDoc(docRef(COLLECTIONS.captures, id), { triaged }),
    onError: (err) => { log.error('could not update capture', err); },
  });
}

export function useDeleteCapture() {
  return useMutation({
    mutationFn: (id: string) => deleteDoc(docRef(COLLECTIONS.captures, id)),
    onError: (err) => { log.error('could not delete capture', err); },
  });
}

export interface NewEvent {
  kind: WritableKind;
  date: string;
  nodeId?: string;
  areas: AreaId[];
  value?: number;
  unit?: string;
  meta?: Record<string, unknown>;
  note?: string;
  /** A caller-chosen id, for the events that are one-per-day.
   *
   *  A habit tick or a night's sleep is a fact about a date, not an occurrence:
   *  writing it twice — a double tap, two open tabs, an offline queue replayed
   *  on reconnect — must overwrite, not duplicate. Omit it and the event gets a
   *  random id, which is right for anything that can genuinely happen twice. */
  id?: string;
}

export function useLogEvent() {
  return useMutation({
    mutationFn: async (input: NewEvent): Promise<string> => {
      const id = input.id ?? newId();
      await setDoc(docRef(COLLECTIONS.events, id), {
        kind: input.kind,
        date: input.date,
        at: serverTimestamp(),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        areas: input.areas,
        ...(input.value !== undefined ? { value: input.value } : {}),
        ...(input.unit ? { unit: input.unit } : {}),
        meta: input.meta ?? {},
        ...(input.note ? { note: input.note } : {}),
        createdAt: serverTimestamp(),
      });
      return id;
    },
    onError: (err) => { log.error('could not log', err); },
  });
}

/** Undo for a just-logged event, and the second tap that un-ticks a habit.
 *  Vault's pattern (ADR 0002 §F7): commit immediately, offer one keystroke to
 *  take it back. */
export function useDeleteEvent() {
  return useMutation({
    mutationFn: (id: string) => deleteDoc(docRef(COLLECTIONS.events, id)),
    onError: (err) => { log.error('could not undo', err); },
  });
}

/** Batched writes cap at 500 operations; 400 leaves room for the seed script's
 *  edge writes in the same batch (reports/workbook-migration.md §Ids). */
export const BATCH_LIMIT = 400;

export async function bulkArchive(ids: string[], archived: boolean): Promise<void> {
  for (let i = 0; i < ids.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db());
    for (const id of ids.slice(i, i + BATCH_LIMIT)) {
      batch.update(docRef(COLLECTIONS.nodes, id), { archived, updatedAt: serverTimestamp() });
    }
    await batch.commit();
  }
}

/**
 * Apply a different patch to each of many nodes, in batches.
 *
 * Per-node rather than one shared patch because the interesting bulk edits are
 * per-node: adding a tag has to preserve the tags each node already has, and
 * undoing any bulk edit means restoring each node's own previous value.
 *
 * An empty string clears the field, matching `useUpdateNode`'s `clear`.
 */
export async function bulkPatch(
  updates: readonly { id: string; patch: Record<string, unknown> }[],
): Promise<void> {
  for (let i = 0; i < updates.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db());
    for (const { id, patch } of updates.slice(i, i + BATCH_LIMIT)) {
      const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
      for (const [key, value] of Object.entries(patch)) {
        clean[key] = value === '' ? deleteField() : value;
      }
      batch.update(docRef(COLLECTIONS.nodes, id), clean);
    }
    await batch.commit();
  }
}

/* ── Accounts and sharing (ADR 0007) ─────────────────────────────────────── */

/**
 * Bring stored access in line with what was shared (lib/sharing.ts). Does not
 * touch `updatedAt`: who can see a note is not an edit to the note.
 */
export async function applyAccess(work: AccessWork): Promise<void> {
  const ops: ((batch: ReturnType<typeof writeBatch>) => void)[] = [
    ...work.patches.map((patch) => (batch: ReturnType<typeof writeBatch>) => {
      batch.update(docRef(COLLECTIONS.nodes, patch.id), {
        readers: patch.readers ?? deleteField(),
        editors: patch.editors ?? deleteField(),
        sharedVia: patch.sharedVia ?? deleteField(),
      });
    }),
    ...work.links.flatMap(({ note, project }) => [
      (batch: ReturnType<typeof writeBatch>) => {
        batch.set(docRef(COLLECTIONS.edges, edgeId(note, 'about', project)), {
          from: note,
          to: project,
          rel: 'about',
          weight: 1,
          confidence: 'explicit',
          createdAt: serverTimestamp(),
        });
      },
      (batch: ReturnType<typeof writeBatch>) => {
        batch.update(docRef(COLLECTIONS.nodes, note), { pendingLink: deleteField() });
      },
    ]),
  ];
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db());
    for (const op of ops.slice(i, i + BATCH_LIMIT)) op(batch);
    await batch.commit();
  }
}

/**
 * A note added to a project that belongs to someone else. It is written into
 * the project owner's space already carrying the project's access, which is
 * exactly what firestore.rules check; `pendingLink` asks the owner's client to
 * write the edge, since only they may write edges in their space.
 */
export function useAddSharedNote() {
  return useMutation({
    mutationFn: async ({
      project,
      ownerUid,
      title,
    }: {
      project: BrainNode;
      ownerUid: string;
      title: string;
    }): Promise<string> => {
      const id = newId();
      await setDoc(doc(col(COLLECTIONS.nodes, spaceOf(ownerUid)), id), {
        ...newNodeDoc({ type: 'note', title, areas: project.areas }),
        pendingLink: project.id,
        sharedVia: project.id,
        readers: project.readers ?? [],
        editors: project.editors ?? [],
      });
      return id;
    },
    onError: (err) => { log.error('could not add shared note', err); },
  });
}

/**
 * Create a Brain account (admin only, enforced by firestore.rules). The login
 * is created first; the `members` document is what actually grants a Brain, so
 * an account whose document never landed can sign in to nothing.
 */
export async function createMember(input: {
  username: string;
  password: string;
  /** The admin's own entry, so the people he creates can share back with him. */
  admin: { uid: string; username: string };
}): Promise<void> {
  const uid = await createAccount(input.username, input.password);
  const batch = writeBatch(db());
  batch.set(docRef(COLLECTIONS.members, uid), {
    username: input.username.trim().toLowerCase(),
    active: true,
    createdAt: serverTimestamp(),
  });
  batch.set(
    docRef(COLLECTIONS.members, input.admin.uid),
    { username: input.admin.username, active: true, createdAt: serverTimestamp() },
    { merge: true },
  );
  await batch.commit();
}

/** Withdraw or restore someone's Brain. Their data is left exactly as it is. */
export const setMemberActive = (uid: string, active: boolean): Promise<void> =>
  updateDoc(docRef(COLLECTIONS.members, uid), { active });
