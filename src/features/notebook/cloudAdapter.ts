import { me } from '@/core/data/firebase';
import { saveCloudNotebook } from '@/core/data/mutations/notebooks';
import {
  availableNotebookName,
  forgetNotebookLink,
  notebookLinkForCloud,
  notebookLinkForName,
  rememberNotebookLink,
} from '@/core/data/notebookSync';
import { readCloudNotebook } from '@/core/data/queries';
import type { SharedNotebook } from '@/types/notebook';

import { bridgeNotebookAdapter, type NotebookAdapter } from './adapter';

const errorCode = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';

/** Local files remain the offline draft; shared saves check the cloud revision first. */
export function cloudNotebookAdapter(base: NotebookAdapter = bridgeNotebookAdapter): NotebookAdapter {
  return {
    ...base,
    async read(name) {
      const local = await base.read(name);
      const uid = me().uid;
      const link = notebookLinkForName(uid, name);
      if (!link) return local;
      let remote: SharedNotebook;
      try {
        remote = await readCloudNotebook(link.ownerUid, link.cloudId);
      } catch (error) {
        if (errorCode(error) === 'permission-denied' || errorCode(error) === 'not-found') {
          forgetNotebookLink(uid, name);
        }
        // A downloaded copy remains useful offline and after access is withdrawn.
        return local;
      }
      if (remote.revision === link.revision) return local;
      const saved = await base.write(name, remote.content, local.updatedAt);
      rememberNotebookLink({ ...link, revision: remote.revision });
      return { content: remote.content, updatedAt: saved.updatedAt };
    },
    async write(name, content, expectedUpdatedAt) {
      const uid = me().uid;
      const link = notebookLinkForName(uid, name);
      if (!link) return base.write(name, content, expectedUpdatedAt);
      let revision: number;
      try {
        revision = await saveCloudNotebook({ id: link.cloudId, ownerUid: link.ownerUid }, {
          name,
          content,
          expectedRevision: link.revision,
        });
      } catch (error) {
        if (errorCode(error) === 'permission-denied') {
          throw new Error(
            'You have view-only access or this notebook is no longer shared. Your local draft is preserved.',
            { cause: error },
          );
        }
        throw error;
      }
      const saved = await base.write(name, content, expectedUpdatedAt);
      rememberNotebookLink({ ...link, revision });
      return saved;
    },
    async rename(name, nextName, expectedUpdatedAt) {
      const uid = me().uid;
      const link = notebookLinkForName(uid, name);
      let revision: number | null = null;
      if (link) {
        const local = await base.read(name);
        revision = await saveCloudNotebook({ id: link.cloudId, ownerUid: link.ownerUid }, {
          name: nextName,
          content: local.content,
          expectedRevision: link.revision,
        });
      }
      const notes = await base.rename(name, nextName, expectedUpdatedAt);
      if (link && revision !== null) {
        rememberNotebookLink({ ...link, localName: nextName, revision });
      }
      return notes;
    },
    async remove(name, expectedUpdatedAt) {
      const notes = await base.remove(name, expectedUpdatedAt);
      forgetNotebookLink(me().uid, name);
      return notes;
    },
  };
}

/** Download a shared cloud copy once, under a name that cannot replace a local file. */
export async function downloadCloudNotebook(
  notebook: SharedNotebook,
  base: NotebookAdapter = bridgeNotebookAdapter,
): Promise<string> {
  const uid = me().uid;
  const existing = notebookLinkForCloud(uid, notebook.id);
  if (existing) return existing.localName;
  const notes = await base.list();
  const name = availableNotebookName(
    notebook.name,
    notes.map((note) => note.name),
  );
  await base.write(name, notebook.content, null);
  rememberNotebookLink({
    accountUid: uid,
    cloudId: notebook.id,
    ownerUid: notebook.ownerUid,
    localName: name,
    revision: notebook.revision,
  });
  return name;
}
