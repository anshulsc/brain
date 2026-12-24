import { useState } from 'react';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';

import { AreaPicker } from '@/components/ui/Chip';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { defaultBrainConfig, newConfigId, useBrainConfig, type BrainConfig, type NodeTemplate } from '@/core/data/config';
import { toastError } from '@/core/state/toast';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import type { NodeType } from '@/types/node';

export default function ConfigDialog({ onClose }: { onClose: () => void }) {
  const remote = useBrainConfig();
  return (
    <Dialog
      open
      wide
      title="Areas & node templates"
      onClose={onClose}
      headerExtra={<IconButton label="Close customization" size="sm" onClick={onClose}><X size={15} /></IconButton>}
    >
      {!remote.hydrated ? <p className="text-xs text-ink-faint">Loading configuration…</p> : (
        <ConfigEditor initial={remote.config} onSave={remote.save} storage={remote.storage} />
      )}
    </Dialog>
  );
}

function ConfigEditor({
  initial,
  onSave,
  storage,
}: {
  initial: BrainConfig;
  onSave: (config: BrainConfig) => Promise<'cloud' | 'local'>;
  storage: 'cloud' | 'local';
}) {
  const [draft, setDraft] = useState<BrainConfig>(() => structuredClone(initial));
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(initial.templates[0]?.id ?? null);
  const [fieldsText, setFieldsText] = useState<Record<string, string>>(() => Object.fromEntries(
    initial.templates.map((template) => [template.id, JSON.stringify(template.fields, null, 2)]),
  ));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const template = draft.templates.find((item) => item.id === selectedTemplate) ?? null;

  const updateTemplate = (id: string, patch: Partial<NodeTemplate>) => {
    setDraft((current) => ({
      ...current,
      templates: current.templates.map((item) => item.id === id ? { ...item, ...patch } : item),
    }));
  };

  const addArea = () => {
    if (draft.areas.length >= 100) return;
    let index = draft.areas.filter((area) => !area.builtIn).length + 1;
    while (draft.areas.some((area) => area.id === `custom-${String(index)}`)) index += 1;
    const id = `custom-${String(index)}`;
    setDraft({ ...draft, areas: [...draft.areas, { id, label: `Custom area ${String(index)}`, builtIn: false }] });
  };

  const addTemplate = () => {
    if (draft.templates.length >= 100) return;
    const next: NodeTemplate = {
      id: newConfigId('template'),
      name: `Template ${String(draft.templates.length + 1)}`,
      type: 'note',
      title: '',
      areas: ['self'],
      tags: [],
      fields: {},
    };
    setDraft({ ...draft, templates: [...draft.templates, next] });
    setSelectedTemplate(next.id);
    setFieldsText((current) => ({ ...current, [next.id]: '{}' }));
  };

  const save = async () => {
    setError(null);
    setNotice(null);
    const templates: NodeTemplate[] = [];
    for (const item of draft.templates) {
      let fields: unknown;
      try {
        fields = JSON.parse(fieldsText[item.id] ?? '{}');
      } catch {
        setError(`Fields for ${item.name || 'the untitled template'} must be valid JSON.`);
        return;
      }
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
        setError(`Fields for ${item.name || 'the untitled template'} must be a JSON object.`);
        return;
      }
      if (!item.name.trim()) {
        setError('Every template needs a name.');
        return;
      }
      if (item.areas.length === 0) {
        setError(`${item.name} needs at least one area.`);
        return;
      }
      templates.push({ ...item, name: item.name.trim(), fields: fields as Record<string, unknown> });
    }

    const labels = draft.areas.map((area) => area.label.trim());
    if (labels.some((label) => !label)) {
      setError('Area names cannot be empty.');
      return;
    }
    const clean: BrainConfig = {
      ...draft,
      areas: draft.areas.map((area, index) => ({ ...area, label: labels[index] ?? area.label })),
      templates,
    };
    setSaving(true);
    try {
      const savedTo = await onSave(clean);
      setDraft(structuredClone(clean));
      setNotice(savedTo === 'cloud' ? 'Saved to meta/config.' : 'Cloud is unavailable; saved on this device.');
    } catch {
      toastError('Could not save the configuration');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-7">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm text-ink-hi">Areas</h3>
            <p className="mt-1 text-xs text-ink-faint">Rename the defaults or add labels for a personal taxonomy.</p>
          </div>
          <Button size="sm" onClick={addArea} disabled={draft.areas.length >= 100}><Plus size={12} /> Add area</Button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {draft.areas.map((area) => (
            <div key={area.id} className="flex items-center gap-1">
              <Input
                aria-label={`Name for ${area.id}`}
                value={area.label}
                maxLength={60}
                onChange={(event) => {
                  const label = event.target.value;
                  setDraft((current) => ({ ...current, areas: current.areas.map((item) => item.id === area.id ? { ...item, label } : item) }));
                }}
              />
              {!area.builtIn && (
                <IconButton label={`Remove ${area.label}`} size="sm" onClick={() => { setDraft({ ...draft, areas: draft.areas.filter((item) => item.id !== area.id) }); }}>
                  <Trash2 size={13} />
                </IconButton>
              )}
            </div>
          ))}
        </div>
        <Button size="sm" variant="ghost" className="self-start" onClick={() => { setDraft({ ...draft, areas: defaultBrainConfig().areas }); }}>
          <RotateCcw size={12} /> Restore default areas
        </Button>
      </section>

      <section className="flex flex-col gap-3 border-t border-hair pt-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm text-ink-hi">Node templates</h3>
            <p className="mt-1 text-xs text-ink-faint">Pre-fill New Node with a type, tags, fields and a Markdown skeleton.</p>
          </div>
          <Button size="sm" onClick={addTemplate} disabled={draft.templates.length >= 100}><Plus size={12} /> Add template</Button>
        </div>
        {draft.templates.length === 0 ? <p className="text-xs text-ink-faint">No custom templates yet.</p> : (
          <div className="grid gap-4 md:grid-cols-[170px_minmax(0,1fr)]">
            <div className="flex flex-col gap-1">
              {draft.templates.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => { setSelectedTemplate(item.id); }}
                  className={`truncate rounded-xs px-2 py-2 text-left text-xs ${item.id === selectedTemplate ? 'bg-raised text-ink-hi' : 'text-ink-lo hover:bg-raised/50'}`}
                >
                  {item.name || 'Untitled template'}
                </button>
              ))}
            </div>
            {template && (
              <div className="flex flex-col gap-4 border border-hair p-3">
                <div className="flex items-end gap-2">
                  <div className="grow"><Field label="Template name">{(field) => <Input {...field} value={template.name} maxLength={80} onChange={(event) => { updateTemplate(template.id, { name: event.target.value }); }} />}</Field></div>
                  <IconButton label={`Delete ${template.name}`} onClick={() => {
                    setDraft({ ...draft, templates: draft.templates.filter((item) => item.id !== template.id) });
                    setSelectedTemplate(draft.templates.find((item) => item.id !== template.id)?.id ?? null);
                  }}><Trash2 size={14} /></IconButton>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Node type">{(field) => <Select {...field} options={TYPE_ORDER.map((type) => type)} value={template.type} onChange={(event) => { updateTemplate(template.id, { type: event.target.value as NodeType }); }} />}</Field>
                  <Field label="Initial title">{(field) => <Input {...field} value={template.title} maxLength={500} onChange={(event) => { updateTemplate(template.id, { title: event.target.value }); }} />}</Field>
                </div>
                <Field label="Summary">{(field) => <Input {...field} value={template.summary ?? ''} maxLength={1000} onChange={(event) => { updateTemplate(template.id, { summary: event.target.value }); }} />}</Field>
                <fieldset><legend className="mb-2 text-2xs uppercase tracking-[0.14em] text-ink-lo">Areas</legend><AreaPicker value={template.areas} onChange={(areas) => { updateTemplate(template.id, { areas }); }} /></fieldset>
                <Field label="Tags" hint="Separate tags with commas.">{(field) => <Input {...field} value={template.tags.join(', ')} onChange={(event) => { updateTemplate(template.id, { tags: event.target.value.split(',').map((tag) => tag.trim()).filter(Boolean) }); }} />}</Field>
                <Field label="Status (optional)">{(field) => <Input {...field} value={template.status ?? ''} onChange={(event) => { updateTemplate(template.id, { status: event.target.value }); }} />}</Field>
                <Field label="Markdown body">{(field) => <Textarea {...field} value={template.body ?? ''} className="min-h-32 font-mono text-xs" onChange={(event) => { updateTemplate(template.id, { body: event.target.value }); }} />}</Field>
                <Field label="Type fields (JSON object)" hint={`Fields are checked against ${TYPE_META[template.type].label.toLowerCase()} rules on creation.`}>
                  {(field) => <Textarea {...field} value={fieldsText[template.id] ?? '{}'} className="min-h-24 font-mono text-xs" onChange={(event) => { setFieldsText((current) => ({ ...current, [template.id]: event.target.value })); }} />}
                </Field>
              </div>
            )}
          </div>
        )}
      </section>

      {error && <p role="alert" className="text-xs text-negative">{error}</p>}
      {notice && <p role="status" className="text-xs text-positive">{notice}</p>}
      <div className="sticky bottom-0 flex items-center gap-2 border-t border-hair bg-base py-3">
        <Button variant="accent" onClick={() => { void save(); }} disabled={saving}>{saving ? 'Saving…' : 'Save configuration'}</Button>
        <span className="text-2xs text-ink-faint">{storage === 'local' ? 'Local fallback is active.' : 'Synced through your private meta/config.'}</span>
      </div>
    </div>
  );
}
