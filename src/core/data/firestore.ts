/**
 * The Firestore half of the boundary. Imported only by lib/queries and
 * lib/mutations, which are imported only by lazy routes — so the 150 kB
 * gzipped Firestore SDK never enters the login shell's graph (ADR 0001 §6).
 */
import {
  collection,
  connectFirestoreEmulator,
  doc,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type CollectionReference,
  type DocumentReference,
  type Firestore,
} from 'firebase/firestore';

import { auth, EMULATOR, ensureApp, isOwner, OWNER_UID } from '@/core/data/firebase';

let dbInstance: Firestore | undefined;
const [firestoreHost = '127.0.0.1', firestorePort = '8080'] = (
  import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
).split(':');

export function db(): Firestore {
  if (!dbInstance) {
    // Offline-first is a non-negotiable: reads come from the local cache and
    // writes queue until reconnection. Multi-tab so two open tabs do
    // not fight over the lease.
    dbInstance = initializeFirestore(ensureApp(), {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
    if (EMULATOR) connectFirestoreEmulator(dbInstance, firestoreHost, Number(firestorePort));
  }
  return dbInstance;
}

export const COLLECTIONS = {
  nodes: 'nodes',
  edges: 'edges',
  events: 'events',
  captures: 'captures',
  meta: 'meta',
  members: 'members',
  notebooks: 'notebooks',
} as const;
export type CollectionName = keyof typeof COLLECTIONS;

/**
 * Where an account's own data lives (ADR 0007). The owner's stays at the root,
 * where it has always been, so nothing of his moved; everyone else gets
 * `users/{uid}/…`. `members` is the one collection every account shares.
 */
export const spaceOf = (uid: string): string => (isOwner(uid) ? '' : `users/${uid}/`);
/** The account a space belongs to — the inverse of `spaceOf`. */
export const ownerOfSpace = (space: string): string => space.split('/')[1] ?? OWNER_UID;

let activeSpace: string | null = null;

/** Nodes shared with this account live in their owner's space. The shared-nodes
 *  listener records where, so every read and write of a node by id reaches the
 *  right document without each caller knowing whose it is. */
const foreign = new Map<string, string>();

/** Switches the active account space, purging stale foreign-node pointers from any prior account. */
export function setSpace(space: string | null): void {
  if (activeSpace !== space) {
    foreign.clear();
    activeSpace = space;
  }
}

export function clearForeignNodes(): void {
  foreign.clear();
}

function home(): string {
  const uid = auth().currentUser?.uid;
  if (!uid) {
    setSpace(null);
    throw new Error('Not signed in');
  }
  const next = spaceOf(uid);
  setSpace(next);
  return next;
}

export function setForeignNodes(spaces: ReadonlyMap<string, string>): void {
  foreign.clear();
  for (const [id, space] of spaces) foreign.set(id, space);
}

export function registerForeignNode(ownerUid: string, id: string): void {
  foreign.set(id, spaceOf(ownerUid));
}

/** Whose node this is, when it is not the signed-in account's own. */
export const foreignOwner = (id: string): string | null => {
  const space = foreign.get(id);
  return space === undefined ? null : ownerOfSpace(space);
};

export function col(name: CollectionName, space = home()): CollectionReference {
  return collection(db(), (name === 'members' ? '' : space) + name);
}

export function docRef(name: CollectionName, id: string): DocumentReference {
  return doc(col(name, name === 'nodes' ? (foreign.get(id) ?? home()) : home()), id);
}
