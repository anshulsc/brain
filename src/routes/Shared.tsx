import { useState } from 'react';
import { Cloud, Download } from 'lucide-react';

import { SharedIcon } from '@/components/icons/NavIcons';
import { Button } from '@/components/ui/Button';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { NodeRow } from '@/features/nodes/NodeRow';
import { downloadCloudNotebook } from '@/features/notebook/cloudAdapter';
import { noteTitle } from '@/features/notebook/markdown';
import { me } from '@/core/data/firebase';
import { useMembers, useNodes, useSharedNodes, useSharedNotebooks, type SharedNode } from '@/core/data/queries';
import { roleOf } from '@/core/domain/sharing';
import { openNotebook } from '@/core/state/ui';
import { toastError } from '@/core/state/toast';
import type { SharedNotebook } from '@/types/notebook';

const DESKTOP = import.meta.env.VITE_DESKTOP === 'true';

/**
 * Everything that crosses between Brains (ADR 0007): what other people shared
 * with this account, grouped under the project it came with, and what this
 * account has shared out. Rows open in the ordinary node panel.
 */
export default function Shared() {
  const self = me();
  const shared = useSharedNodes();
  const notebooks = useSharedNotebooks();
  const members = useMembers();
  const own = useNodes();
  const [opening, setOpening] = useState<string | null>(null);

  const open = async (notebook: SharedNotebook) => {
    setOpening(notebook.id);
    try {
      const name = await downloadCloudNotebook(notebook);
      openNotebook(name);
    } catch {
      toastError('Could not download this notebook');
    } finally {
      setOpening(null);
    }
  };

  const nameOf = (uid: string) => members.data.find((member) => member.id === uid)?.username ?? 'someone';
  const caption = (node: SharedNode) =>
    `from ${nameOf(node.ownerUid)} · ${roleOf(node, self.uid) === 'edit' ? 'can edit' : 'can view'}`;

  const projects = shared.data.filter((node) => node.type === 'project');
  const inProject = (node: SharedNode, project: SharedNode) =>
    node.sharedVia === project.id && node.ownerUid === project.ownerUid;
  const loose = shared.data.filter(
    (node) => node.type !== 'project' && !projects.some((project) => inProject(node, project)),
  );
  const sharedOut = own.data.filter((node) => (node.readers?.length ?? 0) > 0);
  const error = shared.error ?? own.error ?? notebooks.error;
  const errorMessage = (cause: Error) =>
    cause.message.includes('COLLECTION_GROUP_CONTAINS') || cause.message.includes('index is not ready')
      ? 'Sharing indexes are still being prepared. Reload this page in a moment.'
      : cause.message;

  return (
    <div className="mx-auto max-w-[72ch] px-6 md:px-10 py-10 md:py-14">
      <header className="flex flex-col gap-2 mb-9 animate-rise">
        <h1 className="font-display text-2xl leading-none">Shared</h1>
        <p className="text-sm text-ink-lo prose-col">
          Projects, notes and linked items that cross between Brains. To share one of yours, open it
          and choose Share.
        </p>
      </header>

      {error && (
        <div className="flex flex-col gap-2">
          {shared.error && <ErrorState message={errorMessage(shared.error)} onRetry={() => { window.location.reload(); }} />}
          {own.error && <ErrorState message={errorMessage(own.error)} onRetry={() => { window.location.reload(); }} />}
          {notebooks.error && <ErrorState message={errorMessage(notebooks.error)} onRetry={() => { window.location.reload(); }} />}
        </div>
      )}
      {!error && (!shared.hydrated || !own.hydrated || !notebooks.hydrated) ? (
        <SkeletonRows rows={6} />
      ) : !error && shared.data.length === 0 && sharedOut.length === 0 && notebooks.data.length === 0 ? (
        <Empty icon={<SharedIcon />} title="Nothing shared yet." />
      ) : (
        <div className="flex flex-col gap-10">
          {shared.data.length > 0 && (
            <Section title="Shared with me" count={shared.data.length}>
              {projects.map((project) => (
                <li key={project.id} className="flex flex-col">
                  <ul>
                    <NodeRow node={project} />
                  </ul>
                  <p className="pb-1 pl-3 text-2xs text-ink-faint">{caption(project)}</p>
                  <ul className="ml-4 flex flex-col border-l border-hair pl-3">
                    {shared.data
                      .filter((node) => inProject(node, project))
                      .map((note) => (
                        <NodeRow key={note.id} node={note} />
                      ))}
                  </ul>
                </li>
              ))}
              {loose.map((node) => (
                <li key={node.id} className="flex flex-col">
                  <ul>
                    <NodeRow node={node} />
                  </ul>
                  <p className="pb-1 pl-3 text-2xs text-ink-faint">{caption(node)}</p>
                </li>
              ))}
            </Section>
          )}
          {sharedOut.length > 0 && (
            <Section title="Shared by me" count={sharedOut.length}>
              {sharedOut.map((node) => (
                <li key={node.id} className="flex flex-col">
                  <ul>
                    <NodeRow node={node} />
                  </ul>
                  <p className="pb-1 pl-3 text-2xs text-ink-faint">
                    with {(node.readers ?? []).map(nameOf).join(', ')}
                  </p>
                </li>
              ))}
            </Section>
          )}
          {notebooks.data.length > 0 && (
            <Section title="Shared notebooks" count={notebooks.data.length}>
              {notebooks.data.map((notebook) => (
                <li key={notebook.id} className="flex items-center justify-between gap-4 py-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <Cloud size={15} strokeWidth={1.5} className="shrink-0 text-accent" aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate text-sm text-ink-hi">{noteTitle(notebook.content, notebook.name)}</p>
                      <p className="truncate text-2xs text-ink-faint">
                        from {nameOf(notebook.ownerUid)} · {notebook.editors.includes(self.uid) ? 'can edit' : 'view only'} · {notebook.name}.md
                      </p>
                    </div>
                  </div>
                  {DESKTOP ? (
                    <Button size="sm" disabled={opening === notebook.id} onClick={() => { void open(notebook); }}>
                      <Download size={12} strokeWidth={1.5} aria-hidden />
                      {opening === notebook.id ? 'Opening…' : 'Open in Notebook'}
                    </Button>
                  ) : (
                    <span className="shrink-0 text-2xs text-ink-faint">Open in the Mac app</span>
                  )}
                </li>
              ))}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 border-b border-hair pb-2 text-2xs uppercase tracking-[0.14em] text-ink-lo">
        {title}
        <span className="tnum font-mono text-ink-faint">{count}</span>
      </h2>
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  );
}
