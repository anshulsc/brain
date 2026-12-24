import { lazy, Suspense, useMemo, useRef, useState } from 'react';

import { TagEditor } from '@/components/ui/TagEditor';
import { Button } from '@/components/ui/Button';
import { PaneErrorBoundary } from '@/components/ui/PaneErrorBoundary';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/Field';
import { AreaPicker } from '@/components/ui/Chip';
import { fieldSpecsFor, type FieldSpec } from '@/core/data/fieldSpec';
import { useEdges, useNodes } from '@/core/data/queries';
import { counterFor, derivedProgress } from '@/core/domain/progress';
import { diffWikilinkEdges } from '@/core/domain/wikilinks';
import { toIsoDate } from '@/core/utils/dates';
import {
  NodeSaveConflictError,
  useCreateEdge,
  useUpdateNode,
  type NodeDateKey,
  type NodePatch,
} from '@/core/data/mutations';
import { haptic, toastError } from '@/core/state/toast';
import {
  STATUS_BY_TYPE,
  type AreaId,
  type BrainNode,
  type Priority,
  type Rating,
} from '@/types/node';
import { WikilinkTextarea } from './WikilinkAutocomplete';

/**
 * Edit everything about a node in one form.
 *
 * The type-specific half is generated from the Zod schema (lib/fieldSpec.ts) so
 * that a new field in the schema appears here in the same commit. The common
 * half is written out, because those eight fields have real opinions about
 * layout that a generator would flatten.
 *
 * The draft is local until Save. Firestore writes are optimistic and offline,
 * so a keystroke-level autosave would work — but it would also mean a mistyped
 * title is committed before the correction, and every edit would land in the
 * "recently touched" list. Explicit commit with ⌘S or ⌘Enter.
 */
type Draft = {
  title: string;
  summary: string;
  body: string;
  areas: AreaId[];
  tags: string[];
  status: string;
  priority: string;
  rating: string;
  progress: string;
  url: string;
  source: string;
  startedAt: string;
  dueAt: string;
  completedAt: string;
  fields: Record<string, unknown>;
};

/** "lectures done" from the `lecturesDone` key, for the derived-progress hint. */
const counterLabel = (type: BrainNode['type']): string => {
  const counter = counterFor(type);
  if (!counter) return 'the count';
  return counter[0].replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
};

const DATE_KEYS: readonly NodeDateKey[] = ['startedAt', 'dueAt', 'completedAt'];
const DATE_LABEL: Record<NodeDateKey, string> = {
  startedAt: 'Started',
  dueAt: 'Due',
  completedAt: 'Completed',
};

const RichMarkdownEditor =
  import.meta.env.VITE_DESKTOP === 'true'
    ? lazy(() => import('@/features/notebook/RichMarkdownEditor'))
    : null;

function draftOf(node: BrainNode): Draft {
  return {
    title: node.title,
    summary: node.summary ?? '',
    body: node.body ?? '',
    areas: [...node.areas],
    tags: [...node.tags],
    status: node.status ?? '',
    priority: node.priority ?? '',
    rating: node.rating ? String(node.rating) : '',
    progress: node.progress === undefined ? '' : String(Math.round(node.progress * 100)),
    url: node.url ?? '',
    source: node.source ?? '',
    startedAt: toIsoDate(node.startedAt),
    dueAt: toIsoDate(node.dueAt),
    completedAt: toIsoDate(node.completedAt),
    fields: { ...node.fields },
  };
}

export function NodeEditor({ node, onDone }: { node: BrainNode; onDone: () => void }) {
  const update = useUpdateNode();
  const createEdge = useCreateEdge();
  const graphNodes = useNodes();
  const graphEdges = useEdges();
  // Keyed on the node id: opening a different node while the panel is mounted
  // must not carry the previous draft across.
  const [draft, setDraft] = useState<Draft>(() => draftOf(node));
  const [titleError, setTitleError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [copied, setCopied] = useState(false);
  const baseUpdatedAt = useRef(node.updatedAt);

  const specs = useMemo(() => fieldSpecsFor(node.type), [node.type]);
  const statuses = STATUS_BY_TYPE[node.type];

  // Recomputed as the count is typed, so the percent tracks it live rather than
  // only catching up on save.
  const liveProgress = derivedProgress(node.type, draft.fields);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const setField = (key: string, value: unknown) => {
    setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: value } }));
  };

  const save = () => {
    const title = draft.title.trim();
    if (!title) {
      setTitleError('A node needs a title.');
      return;
    }
    if (draft.areas.length === 0) {
      setTitleError('Pick at least one area — colour is how the graph reads.');
      return;
    }
    setTitleError(null);
    setConflict(false);

    const patch: NodePatch = { title, areas: draft.areas };
    const clear: (keyof BrainNode)[] = [];
    const dates: Partial<Record<NodeDateKey, Date>> = {};

    const text = (key: 'summary' | 'body' | 'url' | 'source', value: string) => {
      const v = value.trim();
      if (v) patch[key] = v;
      else if (node[key] !== undefined) clear.push(key);
    };
    text('summary', draft.summary);
    text('body', draft.body);
    text('url', draft.url);
    text('source', draft.source);

    patch.tags = draft.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);

    if (draft.status) patch.status = draft.status;
    else if (node.status !== undefined) clear.push('status');

    if (draft.priority) patch.priority = draft.priority as Priority;
    else if (node.priority !== undefined) clear.push('priority');

    const rating = Number(draft.rating);
    if (rating >= 1 && rating <= 5) patch.rating = rating as Rating;
    else if (node.rating !== undefined) clear.push('rating');

    // A counted type derives its progress; the typed percent is only consulted
    // when there is nothing to count from. See lib/progress.ts.
    const derived = derivedProgress(node.type, draft.fields);
    const pct = Number(draft.progress);
    if (derived !== undefined) {
      patch.progress = derived;
    } else if (draft.progress.trim() && Number.isFinite(pct)) {
      patch.progress = Math.min(1, Math.max(0, pct / 100));
    } else if (node.progress !== undefined) clear.push('progress');

    for (const key of DATE_KEYS) {
      const iso = draft[key];
      if (iso) dates[key] = new Date(`${iso}T00:00:00`);
      else if (node[key] !== undefined) clear.push(key);
    }

    // Empty strings are dropped rather than stored: `fields` is stripped to the
    // type's schema on write, and `''` would survive as a meaningless value.
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(draft.fields)) {
      if (value === '' || value === undefined || value === null) continue;
      if (Array.isArray(value) && value.length === 0) continue;
      fields[key] = value;
    }
    patch.fields = fields;

    update.mutate(
      {
        id: node.id,
        type: node.type,
        patch,
        dates,
        expectedUpdatedAt: baseUpdatedAt.current,
        ...(clear.length ? { clear } : {}),
      },
      {
        onSuccess: () => {
          void (async () => {
            const edgeDiff = diffWikilinkEdges(node.id, draft.body, graphNodes.data, graphEdges.data);
            try {
              for (const edge of edgeDiff.toCreate) await createEdge.mutateAsync(edge);
              haptic();
            } catch {
              toastError('Changes saved, but one or more wikilink edges could not sync.');
            }
            onDone();
          })();
        },
        onError: (error) => {
          if (error instanceof NodeSaveConflictError) setConflict(true);
          else toastError('Could not save changes. Your draft is still here.');
        },
      },
    );
  };

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
          e.preventDefault();
          save();
        }
      }}
    >
      {conflict && (
        <div className="flex flex-col gap-3 rounded-xs border border-negative/40 bg-base p-3" role="alert">
          <div className="flex flex-col gap-1">
            <strong className="text-sm text-ink-hi">A newer version was saved</strong>
            <p className="text-xs text-ink-lo">
              Your draft has not replaced it. Copy your draft to merge it yourself, or discard it to
              read the latest version.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard.writeText(JSON.stringify(draft, null, 2)).then(() => {
                  setCopied(true);
                });
              }}
            >
              {copied ? 'Draft copied' : 'Copy my draft'}
            </Button>
            <Button size="sm" variant="danger" onClick={onDone}>
              Discard and read latest
            </Button>
          </div>
        </div>
      )}
      <Field label="Title" error={titleError ?? undefined}>
        {(field) => (
          <Input
            {...field}
            value={draft.title}
            onChange={(e) => {
              set('title', e.target.value);
            }}
          />
        )}
      </Field>

      <Field label="Summary" hint="One line. It is what every list shows.">
        {(field) => (
          <Input
            {...field}
            value={draft.summary}
            maxLength={1000}
            onChange={(e) => {
              set('summary', e.target.value);
            }}
          />
        )}
      </Field>

      <div className="flex flex-col gap-2">
        <label className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Life area</label>
        <AreaPicker
          value={draft.areas}
          onChange={(areas) => {
            set('areas', areas);
          }}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        {statuses.length > 0 && (
          <Field label="Status">
            {(field) => (
              <Select
                {...field}
                options={statuses}
                placeholder="—"
                value={draft.status}
                onChange={(e) => {
                  set('status', e.target.value);
                }}
              />
            )}
          </Field>
        )}
        <Field label="Priority">
          {(field) => (
            <Select
              {...field}
              options={['low', 'medium', 'high']}
              placeholder="—"
              value={draft.priority}
              onChange={(e) => {
                set('priority', e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label="Progress %"
          {...(liveProgress !== undefined
            ? { hint: `From ${counterLabel(node.type)} — edit the count to change it.` }
            : {})}
        >
          {(field) => (
            <Input
              {...field}
              type="number"
              min={0}
              max={100}
              inputMode="numeric"
              readOnly={liveProgress !== undefined}
              value={
                liveProgress === undefined ? draft.progress : String(Math.round(liveProgress * 100))
              }
              onChange={(e) => {
                set('progress', e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Rating">
          {(field) => (
            <Select
              {...field}
              options={['1', '2', '3', '4', '5']}
              placeholder="—"
              value={draft.rating}
              onChange={(e) => {
                set('rating', e.target.value);
              }}
            />
          )}
        </Field>
      </div>

      <Field label="Link" hint="Recognised automatically — YouTube, arXiv, Substack, GitHub…">
        {(field) => (
          <Input
            {...field}
            type="url"
            inputMode="url"
            placeholder="https://"
            value={draft.url}
            onChange={(e) => {
              set('url', e.target.value);
            }}
          />
        )}
      </Field>

      <div className="grid grid-cols-3 gap-3">
        {DATE_KEYS.map((key) => (
          <Field key={key} label={DATE_LABEL[key]}>
            {(field) => (
              <Input
                {...field}
                type="date"
                value={draft[key]}
                onChange={(e) => {
                  set(key, e.target.value);
                }}
              />
            )}
          </Field>
        ))}
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Tags</label>
        <TagEditor
          tags={draft.tags}
          onChange={(nextTags) => {
            set('tags', nextTags);
          }}
        />
      </div>

      {specs.length > 0 && (
        <fieldset className="flex flex-col gap-4 border-t border-hair pt-5">
          <legend className="sr-only">Type-specific fields</legend>
          <p className="text-2xs uppercase tracking-[0.14em] text-ink-lo -mt-1">
            {node.type} details
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            {specs.map((spec) => (
              <SpecField
                key={spec.key}
                spec={spec}
                value={draft.fields[spec.key]}
                onChange={(v) => {
                  setField(spec.key, v);
                }}
              />
            ))}
          </div>
        </fieldset>
      )}

      <Field
        label="Notes"
        hint={
          RichMarkdownEditor
            ? 'Rendered Markdown with task lists, tables and code. Use the toolbar or Source mode.'
            : 'Markdown. Headings, lists, quotes, links, code.'
        }
      >
        {(field) =>
          RichMarkdownEditor ? (
            <div
              {...field}
              className="min-h-[320px] overflow-hidden rounded-xs border border-hair bg-base"
            >
              <PaneErrorBoundary
                title="Markdown editor"
                resetKey={node.id}
                fallback={() => (
                  <WikilinkTextarea
                    {...field}
                    nodes={graphNodes.data}
                    value={draft.body}
                    rows={12}
                    className="min-h-[320px] rounded-none border-0 font-mono text-xs"
                    onChange={(body) => { set('body', body); }}
                  />
                )}
              >
                <Suspense
                  fallback={
                    <p className="p-4 text-xs text-ink-faint">Loading the Markdown editor…</p>
                  }
                >
                  <RichMarkdownEditor
                    name={node.id}
                    markdown={draft.body}
                    nodes={graphNodes.data}
                    isNew={node.body === undefined}
                    onChange={(body) => {
                      set('body', body);
                    }}
                    onError={(message) => {
                      if (message) toastError(`Markdown rendering failed: ${message}`);
                    }}
                  />
                </Suspense>
              </PaneErrorBoundary>
            </div>
          ) : (
            <WikilinkTextarea
              {...field}
              nodes={graphNodes.data}
              value={draft.body}
              rows={6}
              className="min-h-[140px] font-mono text-xs"
              onChange={(body) => {
                set('body', body);
              }}
            />
          )
        }
      </Field>

      <div className="glass-bar flex items-center gap-2 sticky bottom-0 bg-base border-t border-hair py-3 -mx-4 px-4">
        <Button type="submit" variant="accent" disabled={update.isPending}>
          {update.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <span className="ml-auto text-2xs text-ink-faint">⌘S / ⌘↵ to save</span>
      </div>
    </form>
  );
}

/** One control, chosen by the schema. */
function SpecField({
  spec,
  value,
  onChange,
}: {
  spec: FieldSpec;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  if (spec.control === 'boolean') {
    return (
      <div className="flex items-end pb-2">
        <Checkbox
          checked={value === true}
          label={spec.label}
          onChange={(next) => {
            onChange(next);
          }}
        />
      </div>
    );
  }

  // `fields` values are `unknown` by schema; anything that is not a scalar the
  // control can hold is shown blank rather than as '[object Object]'.
  const asString =
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';

  return (
    <Field label={spec.label + (spec.required ? ' *' : '')}>
      {(field) => {
        if (spec.control === 'enum') {
          return (
            <Select
              {...field}
              options={spec.options ?? []}
              {...(spec.required ? {} : { placeholder: '—' })}
              value={asString}
              onChange={(e) => {
                onChange(e.target.value);
              }}
            />
          );
        }
        if (spec.control === 'textarea') {
          return (
            <Textarea
              {...field}
              rows={3}
              value={asString}
              onChange={(e) => {
                onChange(e.target.value);
              }}
            />
          );
        }
        if (spec.control === 'tags') {
          return (
            <Input
              {...field}
              value={Array.isArray(value) ? value.map(String).join(', ') : asString}
              placeholder="Comma separated"
              onChange={(e) => {
                onChange(
                  e.target.value
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean),
                );
              }}
            />
          );
        }
        if (spec.control === 'number') {
          return (
            <Input
              {...field}
              type="number"
              inputMode="numeric"
              {...(spec.min !== undefined ? { min: spec.min } : {})}
              {...(spec.max !== undefined ? { max: spec.max } : {})}
              value={asString}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange(e.target.value === '' || !Number.isFinite(n) ? '' : n);
              }}
            />
          );
        }
        return (
          <Input
            {...field}
            type={spec.control === 'date' ? 'date' : spec.control === 'url' ? 'url' : 'text'}
            {...(spec.control === 'url' ? { placeholder: 'https://' } : {})}
            value={asString}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
        );
      }}
    </Field>
  );
}
