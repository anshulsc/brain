import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Select } from '@/components/ui/Field';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { me } from '@/core/data/firebase';
import { bulkPatch } from '@/core/data/mutations';
import { useMembers } from '@/core/data/queries';
import { haptic, toastError } from '@/core/state/toast';
import type { BrainNode, ShareRole } from '@/types/node';

const CHOICES = ['no_access', 'can_view', 'can_edit'] as const;
type Choice = (typeof CHOICES)[number];
const ROLE: Record<Choice, ShareRole | null> = { no_access: null, can_view: 'view', can_edit: 'edit' };
const choiceOf = (role: ShareRole | undefined): Choice =>
  role === 'edit' ? 'can_edit' : role === 'view' ? 'can_view' : 'no_access';

/**
 * Who can see these nodes. One row per person with a Brain; for several nodes
 * at once, only the people whose row was changed are touched, so a bulk share
 * never quietly resets what each note had before.
 */
export function ShareDialog({ nodes, onClose }: { nodes: readonly BrainNode[]; onClose: () => void }) {
  const members = useMembers();
  const self = me();
  const [changes, setChanges] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);

  const people = members.data.filter((member) => member.active && member.id !== self.uid);
  const first = nodes[0];
  if (!first) return null;

  /** What everyone selected already agrees on, or '' when they differ. */
  const current = (uid: string): Choice | '' => {
    const choice = choiceOf(first.shares?.[uid]);
    return nodes.every((node) => choiceOf(node.shares?.[uid]) === choice) ? choice : '';
  };

  const save = async () => {
    setBusy(true);
    try {
      await bulkPatch(
        nodes.map((node) => {
          const picked = Object.entries(changes).map(([uid, choice]) => [uid, ROLE[choice]] as const);
          const shares = Object.fromEntries(
            [...Object.entries(node.shares ?? {}), ...picked].filter(([, role]) => role !== null),
          );
          // '' removes the field: a node shared with no one carries no sharing at all.
          return { id: node.id, patch: { shares: Object.keys(shares).length ? shares : '' } };
        }),
      );
      haptic();
      onClose();
    } catch {
      toastError('Could not save sharing');
      setBusy(false);
    }
  };

  const title = nodes.length === 1 ? `Share “${first.title}”` : `Share ${String(nodes.length)} items`;

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="accent"
            disabled={busy || Object.keys(changes).length === 0}
            onClick={() => {
              void save();
            }}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-ink-lo prose-col">
          {nodes.some((node) => node.type === 'project')
            ? 'People you add see the project and every node directly linked to it. Linked notes get the same access; other linked nodes are view-only. Connections beyond those direct links stay private.'
            : 'People you add find this under Shared in their own Brain.'}
        </p>
        {members.error ? (
          <ErrorState message={members.error.message} />
        ) : !members.hydrated ? (
          <SkeletonRows rows={3} />
        ) : people.length === 0 ? (
          <Empty
            title={
              self.admin
                ? 'No one to share with yet. Create an account in Settings, under People.'
                : 'No one else has a Brain yet.'
            }
          />
        ) : (
          <ul className="flex flex-col">
            {people.map((person) => (
              <li
                key={person.id}
                className="flex items-center justify-between gap-4 border-b border-hair py-2 last:border-0"
              >
                <span className="min-w-0 truncate text-sm text-ink-hi">{person.username}</span>
                <Select
                  aria-label={`Access for ${person.username}`}
                  className="w-36"
                  options={CHOICES}
                  value={changes[person.id] ?? current(person.id)}
                  {...(nodes.length > 1 ? { placeholder: 'mixed' } : {})}
                  onChange={(event) => {
                    const value = event.target.value as Choice | '';
                    if (value) setChanges({ ...changes, [person.id]: value });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {nodes.length === 1 && first.sharedVia && (
          <p className="text-2xs text-ink-faint">
            This node is also visible to everyone its directly linked project is shared with.
          </p>
        )}
      </div>
    </Dialog>
  );
}
