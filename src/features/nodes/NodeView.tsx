import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Moon, Pin, PinOff, Plus, Sparkles, Sun, X } from 'lucide-react';

import { Markdown } from '@/components/Markdown';
import { AreaChip, PriorityPill, StatusPill } from '@/components/ui/Chip';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { LinkBadge } from '@/features/links/LinkBadge';
import { EdgeList } from './EdgeList';
import { ProjectTodos } from './ProjectTodos';
import { OwnProjectNotes, SharedProjectNotes } from '@/features/sharing/ProjectNotes';
import { SuggestedLinks } from './SuggestedLinks';
import { HabitHeatmap } from '@/features/habits/HabitHeatmap';
import { SessionButton } from '@/features/session/SessionButton';
import { synthesizeNodeAgentSpec } from '@/features/agents/studio/nodeSpecSynthesis';
import { fieldSpecsFor, formatFieldValue } from '@/core/data/fieldSpec';
import { deadlineLabel, formatDate, formatRelative } from '@/core/utils/dates';
import { useCreateLinkedNode, useUpdateNode } from '@/core/data/mutations';
import { haptic, toastError } from '@/core/state/toast';
import { openNode, openNotebook, useUi } from '@/core/state/ui';
import { STATUS_BY_TYPE, type Priority } from '@/types/node';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { isTimeable } from '@/core/state/session';
import { cx } from '@/core/utils/cx';
import type { Edge } from '@/types/edge';
import type { BrainEvent } from '@/types/event';
import type { BrainNode } from '@/types/node';

/**
 * Everything the app knows about one node, with inline quick editing for tags
 * and key attributes. The order is deliberate:
 * what it is (type & area), what state it is in, what it says, what it is attached to,
 * and only then the bookkeeping dates.
 */
export function NodeView({
  node,
  edges,
  nodes,
  events,
  onEdit,
  access = 'own',
  owner,
}: {
  node: BrainNode;
  edges: Edge[];
  nodes: BrainNode[];
  events: readonly BrainEvent[];
  onEdit: () => void;
  /** What the signed-in account may do with this node. Anything but 'own' is a
   *  node someone shared (ADR 0007): pins, links, to-dos and timing belong to
   *  its owner's Brain and are not shown, and 'view' changes nothing at all. */
  access?: 'own' | 'edit' | 'view';
  /** Whose node it is, when it is not the signed-in account's. */
  owner?: { uid: string; username: string };
}) {
  const mine = access === 'own';
  const canEdit = access !== 'view';
  const update = useUpdateNode();
  const createLinkedNode = useCreateLinkedNode();
  const localNotebookName =
    typeof node.fields.localNotebookName === 'string' ? node.fields.localNotebookName : null;
  const specs = useMemo(() => fieldSpecsFor(node.type), [node.type]);
  // Widened to string[]: the per-type tuples are a union here, and indexOf on a
  // union of tuples resolves its argument to `never`.
  const statuses: readonly string[] = STATUS_BY_TYPE[node.type];

  /** Pinning is what puts a node in the morning deck (lib/morning.ts). It is a
   *  one-tap fact, so it commits straight away rather than through the editor. */
  const togglePin = () => {
    haptic();
    update.mutate(
      { id: node.id, type: node.type, expectedUpdatedAt: node.updatedAt, patch: { pinned: !node.pinned } },
      {
        onError: () => {
          toastError('Could not change the pin');
        },
      },
    );
  };

  const [addingTag, setAddingTag] = useState(false);
  const [newTagInput, setNewTagInput] = useState('');
  const blurTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = null;
  }, [node.id]);
  const clearBlurTimer = (): void => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = null;
  };
  const [notesTheme, setNotesTheme] = useState<'auto' | 'light' | 'dark'>('auto');

  // Collect all known tags across nodes for quick-add autocomplete
  const allKnownTags = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) {
      for (const t of n.tags) {
        if (t) set.add(t.toLowerCase());
      }
    }
    return Array.from(set).sort();
  }, [nodes]);

  const tagSuggestions = useMemo(() => {
    const needle = newTagInput.trim().toLowerCase();
    const current = new Set(node.tags.map((t) => t.toLowerCase()));
    if (!needle) return allKnownTags.filter((t) => !current.has(t)).slice(0, 6);
    return allKnownTags.filter((t) => t.includes(needle) && !current.has(t)).slice(0, 6);
  }, [newTagInput, node.tags, allKnownTags]);

  const handleRemoveTag = (tagToRemove: string) => {
    const nextTags = node.tags.filter((t) => t.toLowerCase() !== tagToRemove.toLowerCase());
    update.mutate(
      { id: node.id, type: node.type, expectedUpdatedAt: node.updatedAt, patch: { tags: nextTags } },
      {
        onSuccess: () => {
          haptic();
        },
        onError: () => {
          toastError('Could not update tags');
        },
      },
    );
  };

  const handleAddTag = (tagToAdd: string) => {
    clearBlurTimer();
    const clean = tagToAdd.trim().toLowerCase().replace(/^#/, '');
    if (!clean || node.tags.some((t) => t.toLowerCase() === clean)) {
      setAddingTag(false);
      setNewTagInput('');
      return;
    }
    const nextTags = [...node.tags, clean];
    update.mutate(
      { id: node.id, type: node.type, expectedUpdatedAt: node.updatedAt, patch: { tags: nextTags } },
      {
        onSuccess: () => {
          haptic();
          setAddingTag(false);
          setNewTagInput('');
        },
        onError: () => {
          toastError('Could not add tag');
        },
      },
    );
  };

  const cycleStatus = () => {
    if (statuses.length === 0) return;
    const currentIndex = node.status ? statuses.indexOf(node.status) : -1;
    const nextStatus = statuses[(currentIndex + 1) % statuses.length];
    if (nextStatus === undefined) return;
    update.mutate(
      { id: node.id, type: node.type, expectedUpdatedAt: node.updatedAt, patch: { status: nextStatus } },
      {
        onSuccess: () => {
          haptic();
        },
        onError: () => {
          toastError('Could not update status');
        },
      },
    );
  };

  const cyclePriority = () => {
    const order: (Priority | undefined)[] = ['low', 'medium', 'high', undefined];
    const currentIndex = order.indexOf(node.priority);
    const next = order[(currentIndex + 1) % order.length];
    update.mutate(
      {
        id: node.id,
        type: node.type,
        expectedUpdatedAt: node.updatedAt,
        patch: next ? { priority: next } : {},
        ...(next ? {} : { clear: ['priority'] }),
      },
      {
        onSuccess: () => {
          haptic();
        },
        onError: () => {
          toastError('Could not update priority');
        },
      },
    );
  };

  // Only fields that actually hold something
  const present = useMemo(
    () =>
      specs
        .map((spec) => ({ spec, value: node.fields[spec.key] }))
        .filter(
          ({ value }) =>
            value !== undefined &&
            value !== null &&
            value !== '' &&
            !(Array.isArray(value) && value.length === 0),
        ),
    [specs, node.fields],
  );

  const deadline =
    typeof node.fields.deadline === 'string' ? deadlineLabel(node.fields.deadline) : null;

  /** Everything already at the other end of an edge, plus the node itself */
  const linked = useMemo(() => {
    const set = new Set<string>([node.id]);
    for (const e of edges) {
      if (e.from === node.id) set.add(e.to);
      else if (e.to === node.id) set.add(e.from);
    }
    return set;
  }, [edges, node.id]);

  const createWikilinkTarget = (title: string) => {
    createLinkedNode.mutate(
      {
        node: { type: 'note', title, areas: node.areas, tags: [] },
        to: node.id,
        rel: 'relates_to',
      },
      {
        onSuccess: (id) => {
          haptic();
          openNode(id);
        },
        onError: () => {
          toastError('Could not create the linked node');
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <TypeBadge type={node.type} size="sm" />
          <div className="flex flex-wrap items-center gap-1.5">
            {node.areas.map((a) => (
              <AreaChip key={a} area={a} />
            ))}
          </div>
        </div>

        <h1 className="font-display text-xl leading-tight text-ink-hi">{node.title}</h1>
        {owner && (
          <p className="text-2xs text-ink-faint">
            Shared by {owner.username} · {canEdit ? 'you can edit' : 'view only'}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {node.status ? (
            <StatusPill
              status={node.status}
              onClick={canEdit && statuses.length > 1 ? cycleStatus : undefined}
            />
          ) : canEdit && statuses.length > 0 ? (
            <button
              type="button"
              onClick={cycleStatus}
              className="hit-target text-2xs font-mono text-ink-faint hover:text-ink-lo border border-dashed border-hair px-1.5 h-5 rounded-xs"
            >
              + status
            </button>
          ) : null}

          {node.priority ? (
            <PriorityPill priority={node.priority} {...(canEdit ? { onClick: cyclePriority } : {})} />
          ) : !canEdit ? null : (
            <button
              type="button"
              onClick={cyclePriority}
              className="hit-target text-2xs font-mono text-ink-faint hover:text-ink-lo border border-dashed border-hair px-1.5 h-5 rounded-xs"
            >
              + priority
            </button>
          )}

          {node.archived && <StatusPill status="archived" />}

          {mine && (
          <button
            type="button"
            onClick={togglePin}
            aria-pressed={node.pinned}
            title={node.pinned ? 'Pinned to the morning cards' : 'Pin to the morning cards'}
            className={cx(
              'hit-target inline-flex items-center gap-1 h-5 px-1.5 rounded-xs border text-2xs font-mono',
              'transition-colors duration-(--duration-micro)',
              node.pinned
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-dashed border-hair text-ink-faint hover:text-ink-lo',
            )}
          >
            {node.pinned ? (
              <Pin size={10} strokeWidth={2} aria-hidden />
            ) : (
              <PinOff size={10} strokeWidth={2} aria-hidden />
            )}
            {node.pinned ? 'morning card' : 'pin'}
          </button>
          )}

          {mine && isTimeable(node.type) && !node.archived && (
            <SessionButton node={node} events={events} />
          )}

          {mine && !node.archived && typeof window !== 'undefined' && Boolean(window.brainOrch) && (
            <button
              type="button"
              title="Synthesize this node + linked graph context and launch in Agent Studio"
              onClick={() => {
                const spec = synthesizeNodeAgentSpec(node, edges, nodes);
                useUi.getState().launchNodeInAgentStudio({
                  nodeId: node.id,
                  title: node.title,
                  spec,
                });
                window.location.hash = '#/agents';
              }}
              className="hit-target inline-flex h-5 items-center gap-1 rounded-xs border border-accent/40 bg-accent-soft px-1.5 font-mono text-2xs text-accent transition-colors hover:bg-accent/20"
            >
              <Sparkles size={10} aria-hidden />
              <span>launch agent</span>
            </button>
          )}

          {mine && localNotebookName && typeof window !== 'undefined' && window.brainAI && (
            <button
              type="button"
              title={`Open ${localNotebookName}.md in the local notebook`}
              onClick={() => {
                useUi.getState().closeNode();
                openNotebook(localNotebookName);
              }}
              className="hit-target inline-flex h-5 items-center gap-1 rounded-xs border border-accent/40 bg-accent-soft px-1.5 font-mono text-2xs text-accent transition-colors hover:bg-accent/20"
            >
              <BookOpen size={10} aria-hidden />
              <span>open notebook</span>
            </button>
          )}
        </div>

        {/* Interactive Tags Row directly in View */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {node.tags.map((t) => (
            <span
              key={t}
              className="group inline-flex items-center gap-1 h-5 px-1.5 rounded-xs bg-inset border border-hair text-2xs font-mono text-ink-lo hover:text-ink-hi"
            >
              #{t}
              <button
                type="button"
                hidden={!canEdit}
                aria-label={`Remove tag ${t}`}
                onClick={() => {
                  handleRemoveTag(t);
                }}
                className="hit-target [--hit-slop:7px] opacity-0 group-hover:opacity-100 text-ink-faint hover:text-negative transition-all duration-(--duration-micro)"
              >
                <X size={10} strokeWidth={2} />
              </button>
            </span>
          ))}

          {!canEdit ? null : addingTag ? (
            <div className="relative inline-flex items-center">
              <input
                autoFocus
                type="text"
                value={newTagInput}
                aria-label={`Add a tag to ${node.title}`}
                placeholder="tag name..."
                onChange={(e) => {
                  setNewTagInput(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    handleAddTag(newTagInput);
                  } else if (e.key === 'Escape') {
                    setAddingTag(false);
                    setNewTagInput('');
                  }
                }}
                onBlur={() => {
                  clearBlurTimer();
                  blurTimerRef.current = window.setTimeout(() => {
                    blurTimerRef.current = null;
                    if (newTagInput.trim()) handleAddTag(newTagInput);
                    setAddingTag(false);
                    setNewTagInput('');
                  }, 180);
                }}
                className="h-5 px-1.5 w-24 bg-raised border border-accent text-2xs font-mono text-ink-hi rounded-xs outline-none"
              />
              {tagSuggestions.length > 0 && (
                <ul className="glass absolute left-0 top-full z-20 mt-1 w-32 max-h-32 overflow-y-auto rounded-xs bg-raised border border-hair shadow-overlay py-0.5">
                  {tagSuggestions.map((s) => (
                    <li key={s}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleAddTag(s);
                        }}
                        className="w-full px-2 py-1 text-left text-2xs font-mono text-ink-lo hover:bg-soft hover:text-ink-hi"
                      >
                        #{s}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAddingTag(true);
              }}
              className="hit-target inline-flex items-center gap-0.5 h-5 px-1.5 rounded-xs border border-dashed border-hair text-2xs font-mono text-ink-faint hover:text-accent hover:border-accent/50 transition-colors duration-(--duration-micro)"
            >
              <Plus size={10} strokeWidth={2} />
              tag
            </button>
          )}
        </div>

        {node.summary && <p className="text-sm text-ink prose-col">{node.summary}</p>}

        {(node.url !== undefined || node.progress !== undefined) && (
          <div className="flex flex-wrap items-center gap-3">
            <LinkBadge url={node.url} />
            {node.progress !== undefined && <Progress value={node.progress} />}
          </div>
        )}

        {deadline && (
          <p className="text-xs text-ink-lo">
            Deadline {formatDate(`${String(node.fields.deadline)}T00:00:00`)}
            <span
              className={cx(
                'ml-1.5',
                deadline.includes('ago') ? 'text-negative' : 'text-ink-faint',
              )}
            >
              ({deadline})
            </span>
          </p>
        )}
      </header>

      {present.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="text-2xs uppercase tracking-[0.14em] text-ink-lo border-b border-hair pb-2">
            {TYPE_META[node.type].label} details
          </h3>
          <dl className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
            {present.map(({ spec, value }) => (
              <div key={spec.key} className="flex flex-col gap-0.5 min-w-0">
                <dt className="text-2xs uppercase tracking-[0.1em] text-ink-faint">{spec.label}</dt>
                <dd className="text-sm text-ink-hi break-words">
                  {spec.control === 'url' && typeof value === 'string' ? (
                    <LinkBadge url={value} size="sm" />
                  ) : (
                    formatFieldValue(value, spec)
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {node.type === 'habit' && <HabitHeatmap habit={node} events={events} />}

      {mine && node.type === 'project' && <ProjectTodos project={node} nodes={nodes} edges={edges} />}

      {node.type === 'project' &&
        (owner ? (
          <SharedProjectNotes project={node} ownerUid={owner.uid} canAdd={canEdit} />
        ) : (
          <OwnProjectNotes project={node} nodes={nodes} edges={edges} />
        ))}

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 border-b border-hair pb-2">
          <h3 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">Notes</h3>
          <div className="flex items-center gap-2">
            {node.body && (
              <div
                role="group"
                aria-label="Notes markdown theme"
                className="inline-flex items-center rounded-xs border border-hair bg-inset p-0.5"
              >
                <button
                  type="button"
                  title="Light markdown view"
                  aria-label="Light markdown view"
                  aria-pressed={notesTheme === 'light'}
                  onClick={() => { setNotesTheme((t) => (t === 'light' ? 'auto' : 'light')); }}
                  className={cx(
                    'grid size-5 place-items-center rounded-xs transition-colors',
                    notesTheme === 'light' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  <Sun size={10} aria-hidden />
                </button>
                <button
                  type="button"
                  title="Dark markdown view"
                  aria-label="Dark markdown view"
                  aria-pressed={notesTheme === 'dark'}
                  onClick={() => { setNotesTheme((t) => (t === 'dark' ? 'auto' : 'dark')); }}
                  className={cx(
                    'grid size-5 place-items-center rounded-xs transition-colors',
                    notesTheme === 'dark' ? 'bg-raised text-ink-hi' : 'text-ink-faint hover:text-ink-hi',
                  )}
                >
                  <Moon size={10} aria-hidden />
                </button>
              </div>
            )}
            <button
              type="button"
              hidden={!canEdit}
              onClick={onEdit}
              className="hit-target text-2xs text-accent hover:text-ink-hi"
            >
              Edit notes
            </button>
          </div>
        </div>
        {node.body ? (
          <div
            data-md-theme={notesTheme === 'auto' ? undefined : notesTheme}
            className={cx(
              notesTheme !== 'auto' && 'rounded-sm border border-hair bg-void p-4 text-ink transition-colors',
            )}
          >
            <Markdown
              source={node.body}
              variant="document"
              wikilinks={{
                nodes,
                ...(mine ? { onCreate: createWikilinkTarget } : {}),
              }}
            />
          </div>
        ) : !canEdit ? null : (
          <button
            type="button"
            onClick={onEdit}
            className="self-start rounded-xs border border-dashed border-hair px-3 py-4 text-left text-xs text-ink-faint hover:border-accent/40 hover:text-ink-lo"
          >
            Add notes in the Markdown editor…
          </button>
        )}
      </section>

      {mine && <EdgeList node={node} edges={edges} nodes={nodes} linked={linked} />}

      {mine && <SuggestedLinks node={node} nodes={nodes} linked={linked} />}

      <footer className="flex flex-col gap-1 border-t border-hair pt-4 text-2xs text-ink-faint">
        <Line label="Started" value={formatDate(node.startedAt)} />
        <Line label="Due" value={formatDate(node.dueAt)} />
        <Line label="Completed" value={formatDate(node.completedAt)} />
        <Line label="Created" value={formatDate(node.createdAt)} />
        <Line label="Last edited" value={formatRelative(node.updatedAt)} />
        {typeof node.source === 'string' && <Line label="Source" value={node.source} />}
      </footer>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  if (value === '—') return null;
  return (
    <p className="flex gap-3">
      <span className="w-[10ch] shrink-0 uppercase tracking-[0.1em]">{label}</span>
      <span className="text-ink-lo">{value}</span>
    </p>
  );
}

function Progress({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  return (
    <span className="inline-flex items-center gap-2">
      <span className="block w-24 h-1 rounded-xs bg-inset overflow-hidden">
        <span
          className="block h-full bg-accent/70 rounded-xs"
          style={{ width: `${String(pct)}%` }}
        />
      </span>
      <span className="tnum font-mono text-2xs text-ink-lo">{pct}%</span>
    </span>
  );
}
