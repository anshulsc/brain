import { useMemo, useState } from 'react';
import { Eye, FileCheck2, Link2, PenLine } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { Button } from '@/components/ui/Button';
import { AreaPicker } from '@/components/ui/Chip';
import { Dialog } from '@/components/ui/Dialog';
import { Field, Input, Select } from '@/components/ui/Field';
import { TagEditor } from '@/components/ui/TagEditor';
import { cx } from '@/core/utils/cx';
import { useCreateLinkedNode, useCreateNode } from '@/core/data/mutations';
import { useNodes } from '@/core/data/queries';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import { haptic, toastError } from '@/core/state/toast';
import { openNode } from '@/core/state/ui';
import type { AreaId, NodeType } from '@/types/node';
import type { SaveNodeDraft } from './sessionNodeDraft';

interface DialogProps {
  draft: SaveNodeDraft | null;
  onClose: () => void;
}

export function SaveSessionNodeDialog({ draft, onClose }: DialogProps) {
  if (!draft) return null;
  return (
    <Dialog open onClose={onClose} title="Save as Brain Node" wide>
      <SaveSessionNodeForm
        key={`${draft.title}::${String(draft.body.length)}`}
        draft={draft}
        onDone={onClose}
      />
    </Dialog>
  );
}

function SaveSessionNodeForm({
  draft,
  onDone,
}: {
  draft: SaveNodeDraft;
  onDone: () => void;
}) {
  const [title, setTitle] = useState(draft.title);
  const [type, setType] = useState<NodeType>(draft.defaultType ?? 'note');
  const [areas, setAreas] = useState<AreaId[]>(['craft']);
  const [tags, setTags] = useState<string[]>(draft.tags);
  const [body, setBody] = useState(draft.body);
  const [templateMode, setTemplateMode] = useState<'session' | 'adr'>('session');
  const [linkedNodeId, setLinkedNodeId] = useState(draft.linkedNodeId ?? '');
  const [bodyTab, setBodyTab] = useState<'write' | 'preview'>('write');
  const [error, setError] = useState<string | null>(null);
  const create = useCreateNode();
  const createLinked = useCreateLinkedNode();
  const { data: allNodes } = useNodes();

  const linkableNodes = useMemo(
    () => allNodes.filter((n) => !n.archived).slice(0, 60),
    [allNodes],
  );

  const switchTemplate = (next: 'session' | 'adr'): void => {
    setTemplateMode(next);
    if (next === 'adr' && draft.adrBody) {
      setBody(draft.adrBody);
      if (!tags.includes('adr')) setTags((prev) => Array.from(new Set([...prev, 'adr'])).slice(0, 8));
      if (!title.startsWith('ADR:')) setTitle(`ADR: ${draft.title}`.slice(0, 120));
    } else {
      setBody(draft.body);
      if (title.startsWith('ADR: ')) setTitle(draft.title);
    }
  };

  const saving = create.isPending || createLinked.isPending;

  const submit = (openAfter: boolean): void => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Give the node a title.');
      return;
    }
    if (areas.length === 0) {
      setError('Pick at least one area.');
      return;
    }
    setError(null);
    const nodePayload = {
      type,
      title: cleanTitle,
      areas,
      tags,
      ...(draft.summary ? { summary: draft.summary } : {}),
      ...(body.trim() ? { body: body.trim() } : {}),
    };
    const callbacks = {
      onSuccess: (id: string) => {
        haptic();
        onDone();
        if (openAfter) openNode(id);
      },
      onError: () => {
        toastError('Could not save Brain node');
      },
    };
    if (linkedNodeId) {
      createLinked.mutate({ node: nodePayload, to: linkedNodeId, rel: 'part_of' }, callbacks);
    } else {
      create.mutate(nodePayload, callbacks);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit(true);
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_160px]">
        <Field label="Title" error={error ?? undefined}>
          {(field) => (
            <Input
              {...field}
              autoFocus
              value={title}
              placeholder="Name this node"
              onChange={(e) => { setTitle(e.target.value); }}
            />
          )}
        </Field>

        <Field label="Type">
          {(field) => (
            <Select
              {...field}
              options={TYPE_ORDER}
              value={type}
              onChange={(e) => { setType(e.target.value as NodeType); }}
            />
          )}
        </Field>
      </div>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-2xs uppercase tracking-[0.14em] text-ink-lo">Areas</legend>
        <AreaPicker value={areas} onChange={setAreas} />
      </fieldset>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Tags</label>
          <TagEditor tags={tags} onChange={setTags} placeholder="Add tag…" />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="inline-flex items-center gap-1 text-2xs uppercase tracking-[0.14em] text-ink-lo">
            <Link2 size={10} aria-hidden /> Link to Brain Node (optional)
          </label>
          <select
            aria-label="Link to Brain Node"
            value={linkedNodeId}
            onChange={(e) => { setLinkedNodeId(e.target.value); }}
            className="h-8.5 rounded-sm border border-hair bg-inset px-2 text-xs text-ink-hi focus:border-soft focus:outline-none"
          >
            <option value="" className="bg-base text-ink-lo">Standalone node</option>
            {linkableNodes.map((n) => (
              <option key={n.id} value={n.id} className="bg-base text-ink-hi">
                [{TYPE_META[n.type].label}] {n.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Markdown Content</span>
            {draft.adrBody && (
              <div className="inline-flex rounded-sm border border-hair bg-inset p-0.5">
                <button
                  type="button"
                  onClick={() => { switchTemplate('session'); }}
                  className={cx(
                    'rounded-xs px-2 py-0.5 text-2xs transition-colors',
                    templateMode === 'session' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  Session Log
                </button>
                <button
                  type="button"
                  onClick={() => { switchTemplate('adr'); }}
                  className={cx(
                    'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-2xs transition-colors',
                    templateMode === 'adr' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  <FileCheck2 size={10} aria-hidden /> Decision (ADR)
                </button>
              </div>
            )}
          </div>
          <div className="inline-flex rounded-sm border border-hair bg-inset p-0.5">
            <button
              type="button"
              onClick={() => { setBodyTab('write'); }}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-2xs transition-colors',
                bodyTab === 'write' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <PenLine size={11} aria-hidden /> Write
            </button>
            <button
              type="button"
              onClick={() => { setBodyTab('preview'); }}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-2xs transition-colors',
                bodyTab === 'preview' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
              )}
            >
              <Eye size={11} aria-hidden /> Preview
            </button>
          </div>
        </div>

        {bodyTab === 'write' ? (
          <textarea
            rows={10}
            value={body}
            onChange={(e) => { setBody(e.target.value); }}
            placeholder="Session notes, summary, and evidence…"
            className="w-full resize-y rounded-sm border border-hair bg-inset px-3 py-2 font-mono text-xs leading-5 text-ink-hi placeholder:text-ink-faint focus:border-soft focus:outline-none"
          />
        ) : (
          <div className="max-h-64 overflow-y-auto rounded-sm border border-hair bg-inset px-4 py-3">
            {body.trim() ? (
              <Markdown source={body} variant="document" />
            ) : (
              <p className="text-xs italic text-ink-faint">Nothing to preview yet.</p>
            )}
          </div>
        )}
      </div>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-hair pt-3">
        <span className="text-2xs text-ink-faint">
          Saved directly to your Brain graph as a {TYPE_META[type].label.toLowerCase()}.
        </span>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={() => { submit(false); }}
          >
            Save &amp; Stay
          </Button>
          <Button type="submit" variant="accent" disabled={saving}>
            {saving ? 'Saving…' : 'Save & Open'}
          </Button>
        </div>
      </div>
    </form>
  );
}
