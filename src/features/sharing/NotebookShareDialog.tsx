import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Select } from '@/components/ui/Field';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { me } from '@/core/data/firebase';
import { createCloudNotebook, updateCloudNotebookAccess } from '@/core/data/mutations/notebooks';
import { useMembers } from '@/core/data/queries';
import { toastError } from '@/core/state/toast';
import type { SharedNotebook } from '@/types/notebook';
import type { ShareRole } from '@/types/node';

type Choice = 'no_access' | 'can_view' | 'can_edit';
const CHOICES: readonly Choice[] = ['no_access', 'can_view', 'can_edit'];

export function NotebookShareDialog({
  name,
  content,
  notebook,
  onShared,
  onClose,
}: {
  name: string;
  content: string;
  /** Null until this local file is first uploaded. */
  notebook: SharedNotebook | null;
  onShared: (cloudId: string) => void;
  onClose: () => void;
}) {
  const members = useMembers();
  const self = me();
  const [changes, setChanges] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const people = members.data.filter((member) => member.active && member.id !== self.uid);
  const current = (uid: string): Choice =>
    notebook?.editors.includes(uid) ? 'can_edit' : notebook?.readers.includes(uid) ? 'can_view' : 'no_access';

  const save = async () => {
    const access: Record<string, ShareRole> = {};
    for (const person of people) {
      const choice = changes[person.id] ?? current(person.id);
      if (choice !== 'no_access') access[person.id] = choice === 'can_edit' ? 'edit' : 'view';
    }
    if (Object.keys(access).length === 0 && !notebook) {
      toastError('Choose at least one person to share with');
      return;
    }
    setBusy(true);
    try {
      let id: string;
      if (notebook) {
        await updateCloudNotebookAccess(notebook, access);
        id = notebook.id;
      } else {
        id = await createCloudNotebook({ name, content, access });
      }
      onShared(id);
      onClose();
    } catch {
      toastError('Could not save notebook sharing');
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Share “${name}.md”`}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="accent" disabled={busy} onClick={() => { void save(); }}>
            {busy ? 'Saving…' : notebook ? 'Save access' : 'Share notebook'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-ink-lo prose-col">
          People receive a synced Markdown copy in Brain. Editors save with revision checks, so a
          newer version is never silently overwritten. Other local notes stay private.
        </p>
        {members.error ? (
          <ErrorState message={members.error.message} />
        ) : !members.hydrated ? (
          <SkeletonRows rows={3} />
        ) : people.length === 0 ? (
          <Empty title="Create an account in Settings → People before sharing a notebook." />
        ) : (
          <ul className="flex flex-col">
            {people.map((person) => (
              <li key={person.id} className="flex items-center justify-between gap-4 border-b border-hair py-2 last:border-0">
                <span className="min-w-0 truncate text-sm text-ink-hi">{person.username}</span>
                <Select
                  aria-label={`Notebook access for ${person.username}`}
                  className="w-36"
                  options={CHOICES}
                  value={changes[person.id] ?? current(person.id)}
                  onChange={(event) => {
                    setChanges({ ...changes, [person.id]: event.target.value as Choice });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {notebook && (
          <p className="text-2xs text-ink-faint">
            Choosing No access for everyone makes the cloud copy private to you. Downloaded copies
            are not deleted from other people’s devices.
          </p>
        )}
      </div>
    </Dialog>
  );
}
