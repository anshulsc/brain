import { useState } from 'react';

import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Field, Input, Select } from '@/components/ui/Field';
import { AreaPicker } from '@/components/ui/Chip';
import { TagEditor } from '@/components/ui/TagEditor';
import { RecognisedBadge } from '@/features/links/LinkBadge';
import { useCreateNode } from '@/core/data/mutations';
import { templateDefaults, useBrainConfig } from '@/core/data/config';
import { recogniseLink, titleFromLink } from '@/core/domain/links';
import { openNode, useUi } from '@/core/state/ui';
import { haptic, toastError } from '@/core/state/toast';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import type { AreaId, NodeType } from '@/types/node';

/**
 * Making something deliberately, as opposed to capturing a thought and sorting
 * it later.
 *
 * Paste a URL into the first box and it splits: the link is lifted out and
 * named for you from its own slug, and the name stays editable. The URL is
 * never the title — a list of `https://…` is a list nobody reads — but neither
 * is the guess forced on you.
 *
 * Nothing is written until Create, so an abandoned dialog leaves no empty
 * document behind.
 */
export function NewNodeDialog() {
  const open = useUi((s) => s.newNodeOpen);
  const close = useUi((s) => s.closeNewNode);

  if (!open) return null;
  return (
    <Dialog open onClose={close} title="New node">
      <NewNodeForm onDone={close} />
    </Dialog>
  );
}

function NewNodeForm({ onDone }: { onDone: () => void }) {
  const [entry, setEntry] = useState('');
  const [title, setTitle] = useState('');
  /** True once the name has been typed by hand — after that a further paste
   *  into the first box must not overwrite it. */
  const [titleTouched, setTitleTouched] = useState(false);
  const [type, setType] = useState<NodeType>(() => useUi.getState().newNodeType);
  const [areas, setAreas] = useState<AreaId[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useCreateNode();
  const config = useBrainConfig();
  const template = config.config.templates.find((item) => item.id === templateId) ?? null;
  const defaults = template ? templateDefaults(template) : null;

  const link = recogniseLink(entry.trim());
  const effectiveType: NodeType = link ? (link.source?.nodeType ?? 'link') : type;
  const name = (link ? title : entry).trim();

  const onEntryChange = (next: string) => {
    setEntry(next);
    if (titleTouched) return;
    const found = recogniseLink(next.trim());
    if (found) setTemplateId('');
    setTitle(found ? titleFromLink(found) : '');
  };

  const submit = () => {
    if (!name) {
      setError(link ? 'Give the link a name.' : 'Give it a name.');
      return;
    }
    if (areas.length === 0) {
      setError('Pick at least one area.');
      return;
    }
    create.mutate(
      {
        type: effectiveType,
        title: name,
        areas,
        tags,
        ...(defaults?.summary ? { summary: defaults.summary } : {}),
        ...(defaults?.body ? { body: defaults.body } : {}),
        ...(defaults?.status ? { status: defaults.status } : {}),
        ...(defaults?.url ? { url: defaults.url } : {}),
        ...(defaults ? { fields: defaults.fields } : {}),
        ...(link ? { url: link.clean } : {}),
        ...(link?.source && effectiveType === 'link'
          ? { fields: { kind: link.source.kind, platform: link.source.label } }
          : {}),
      },
      {
        onSuccess: (id) => {
          haptic();
          onDone();
          // Straight into the editor: creating is the start of filling it in,
          // not the end of it.
          openNode(id, { edit: true });
        },
        onError: () => {
          toastError('Could not create that');
        },
      },
    );
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {config.config.templates.length > 0 && (
        <Field label="Template" hint="Apply a reusable starting point; everything stays editable.">
          {(field) => (
            <select
              {...field}
              value={templateId}
              onChange={(event) => {
                const id = event.target.value;
                setTemplateId(id);
                const selected = config.config.templates.find((item) => item.id === id);
                if (!selected) return;
                const next = templateDefaults(selected);
                setEntry(next.title);
                setTitle(next.title);
                setTitleTouched(false);
                setType(next.type);
                setAreas([...next.areas]);
                setTags([...next.tags]);
                setError(null);
              }}
              className="h-9 w-full cursor-pointer appearance-none rounded-xs border border-hair bg-inset px-2.5 text-sm text-ink-hi outline-none focus:border-accent"
            >
              <option value="">No template</option>
              {config.config.templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          )}
        </Field>
      )}

      <Field
        label={link ? 'Link' : 'Name'}
        error={link ? undefined : (error ?? undefined)}
        hint={link ? undefined : 'Or paste a URL and it will be recognised.'}
      >
        {(field) => (
          <Input
            {...field}
            autoFocus
            value={entry}
            placeholder="What is it? Or paste a link"
            onChange={(e) => {
              onEntryChange(e.target.value);
            }}
          />
        )}
      </Field>

      {link && (
        <>
          <div className="flex items-center gap-2 -mt-2">
            <RecognisedBadge link={link} size="sm" />
            <span className="text-2xs text-ink-faint">
              saved as a {TYPE_META[effectiveType].label.toLowerCase()}
            </span>
          </div>

          <Field label="Call it" error={error ?? undefined} hint="Guessed from the link. Change it.">
            {(field) => (
              <Input
                {...field}
                value={title}
                placeholder="Name this link"
                onChange={(e) => {
                  setTitle(e.target.value);
                  setTitleTouched(true);
                }}
              />
            )}
          </Field>
        </>
      )}

      {!link && (
        <Field label="Type">
          {(field) => (
            <Select
              {...field}
              options={TYPE_ORDER}
              value={type}
              onChange={(e) => {
                setType(e.target.value as NodeType);
                setTemplateId('');
              }}
            />
          )}
        </Field>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-2xs uppercase tracking-[0.14em] text-ink-lo mb-1.5">Areas</legend>
        <AreaPicker value={areas} onChange={setAreas} />
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Tags (optional)</label>
        <TagEditor tags={tags} onChange={setTags} placeholder="Add tag..." />
      </div>

      <div className="flex items-center gap-2 mt-2">
        <Button type="submit" variant="accent" disabled={create.isPending}>
          {create.isPending ? 'Creating…' : `Create ${TYPE_META[effectiveType].label.toLowerCase()}`}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
