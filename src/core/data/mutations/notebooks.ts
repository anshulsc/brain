import {
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { nanoid } from 'nanoid';

import { me } from '@/core/data/firebase';
import { col, COLLECTIONS, db, spaceOf } from '@/core/data/firestore';
import type { SharedNotebook } from '@/types/notebook';
import type { ShareRole } from '@/types/node';

export class NotebookConflictError extends Error {
  constructor() {
    super('Someone saved a newer version of this notebook.');
    this.name = 'NotebookConflictError';
  }
}

const ref = (ownerUid: string, id: string) => doc(col(COLLECTIONS.notebooks, spaceOf(ownerUid)), id);
const accessFields = (access: Readonly<Record<string, ShareRole>>) => ({
  readers: Object.keys(access).sort(),
  editors: Object.keys(access)
    .filter((uid) => access[uid] === 'edit')
    .sort(),
});

/** First upload of a local Markdown file. Its owner remains the signed-in account. */
export async function createCloudNotebook(input: {
  name: string;
  content: string;
  access: Readonly<Record<string, ShareRole>>;
}): Promise<string> {
  const id = nanoid(12);
  await setDoc(ref(me().uid, id), {
    name: input.name,
    content: input.content,
    ...accessFields(input.access),
    revision: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return id;
}

export async function updateCloudNotebookAccess(
  notebook: Pick<SharedNotebook, 'id' | 'ownerUid'>,
  access: Readonly<Record<string, ShareRole>>,
): Promise<void> {
  await updateDoc(ref(notebook.ownerUid, notebook.id), accessFields(access));
}

/** Compare-and-swap. Firestore transactions fail offline, preserving the local draft. */
export async function saveCloudNotebook(
  notebook: Pick<SharedNotebook, 'id' | 'ownerUid'>,
  input: { name: string; content: string; expectedRevision: number },
): Promise<number> {
  const document = ref(notebook.ownerUid, notebook.id);
  return runTransaction(db(), async (transaction) => {
    const current = await transaction.get(document);
    if (!current.exists() || current.data().revision !== input.expectedRevision) {
      throw new NotebookConflictError();
    }
    const revision = input.expectedRevision + 1;
    transaction.update(document, {
      name: input.name,
      content: input.content,
      revision,
      updatedAt: serverTimestamp(),
    });
    return revision;
  });
}
