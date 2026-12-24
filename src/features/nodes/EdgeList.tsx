import { useMemo, useState } from 'react';
import { Plus, Unlink, X } from 'lucide-react';

import { Button, IconButton } from '@/components/ui/Button';
import { Select } from '@/components/ui/Field';
import { AreaDot } from '@/components/ui/Chip';
import { NodePicker } from './NodePicker';
import { useCreateEdge, useDeleteEdge, useUpdateNode } from '@/core/data/mutations';
import { openNode } from '@/core/state/ui';
import { toastError, toastUndo, haptic } from '@/core/state/toast';
import {
  convertMentionToWikilink,
  diffWikilinkEdges,
  findExplicitBacklinks,
  findUnlinkedMentions,
  type UnlinkedMention,
} from '@/core/domain/wikilinks';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { cx } from '@/core/utils/cx';
import { EDGE_LABELS, EDGE_RELS, SYMMETRIC_RELS, edgeId, type Edge, type EdgeRel } from '@/types/edge';
import type { BrainNode } from '@/types/node';

/**
 * The edge list is the part that makes this a brain rather than a list of lists
 * Everything is a node, and nodes link to each other.
 *
 * A symmetric relation is stored once and rendered both ways (DATAMODEL.md
 * §4), so this walks *all* edges and keeps any whose `from` or `to` is this
 * node, presenting each from this node's point of view.
 */
interface Connection {
  edge: Edge;
  other: BrainNode | null;
  otherId: string;
  /** True when this node is the `to` end of a directed relation. */
  inbound: boolean;
}

export function EdgeList({
  node,
  edges,
  nodes,
  linked,
}: {
  node: BrainNode;
  edges: Edge[];
  nodes: BrainNode[];
  /** Ids already connected, plus the node itself — greyed in the picker. */
  linked: ReadonlySet<string>;
}) {
  const createEdge = useCreateEdge();
  const deleteEdge = useDeleteEdge();
  const updateNode = useUpdateNode();
  const [adding, setAdding] = useState(false);
  const [rel, setRel] = useState<EdgeRel>('relates_to');
  const [converting, setConverting] = useState<string | null>(null);

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const connections = useMemo<Connection[]>(() => {
    const out: Connection[] = [];
    for (const e of edges) {
      if (e.from === node.id) {
        out.push({ edge: e, otherId: e.to, other: byId.get(e.to) ?? null, inbound: false });
      } else if (e.to === node.id) {
        out.push({ edge: e, otherId: e.from, other: byId.get(e.from) ?? null, inbound: true });
      }
    }
    // Explicit links first, then alphabetical — inferred edges from the
    // migration are background, hand-made ones are the point.
    return out.sort((a, b) => {
      if (a.edge.confidence !== b.edge.confidence) return a.edge.confidence === 'explicit' ? -1 : 1;
      return (a.other?.title ?? '').localeCompare(b.other?.title ?? '');
    });
  }, [edges, node.id, byId]);

  const backlinks = useMemo(() => findExplicitBacklinks(node, nodes, edges), [edges, node, nodes]);
  const mentions = useMemo(() => findUnlinkedMentions(node, nodes), [node, nodes]);

  const convertMention = async (mention: UnlinkedMention) => {
    const source = byId.get(mention.node.id) ?? mention.node;
    const body = source.body ?? '';
    const nextBody = convertMentionToWikilink(body, mention, node.title);
    if (nextBody === body) {
      toastError('That mention changed before it could be linked. Review the latest text.');
      return;
    }
    setConverting(source.id);
    let bodySynced = false;
    try {
      await updateNode.mutateAsync({
        id: source.id,
        type: source.type,
        expectedUpdatedAt: source.updatedAt,
        patch: { body: nextBody },
      });
      bodySynced = true;
      const edgeDiff = diffWikilinkEdges(source.id, nextBody, nodes, edges);
      await Promise.all(edgeDiff.toCreate.map((edge) => createEdge.mutateAsync(edge)));
      haptic();
    } catch {
      toastError(
        bodySynced
          ? 'The mention was converted, but its graph edge could not sync.'
          : 'Could not convert the mention.',
      );
    } finally {
      setConverting(null);
    }
  };

  const link = (target: BrainNode) => {
    createEdge.mutate(
      { from: node.id, to: target.id, rel },
      {
        onSuccess: () => {
          haptic();
          setAdding(false);
          const id = edgeId(node.id, rel, target.id);
          toastUndo(`Linked to ${target.title}`, () => {
            deleteEdge.mutate(id);
          });
        },
        onError: () => {
          toastError('Could not link');
        },
      },
    );
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3 border-b border-hair pb-2">
        <h3 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          Connections
          <span className="tnum font-mono text-ink-faint ml-2">{connections.length}</span>
        </h3>
        {!adding && (
          <Button size="sm" variant="ghost" onClick={() => { setAdding(true); }}>
            <Plus size={12} strokeWidth={1.5} />
            Link
          </Button>
        )}
      </div>

      {adding && (
        <div className="flex flex-col gap-2 rounded-xs border border-hair bg-inset p-3">
          <div className="flex items-center gap-2">
            <span className="text-2xs text-ink-lo shrink-0">This node</span>
            <Select
              options={EDGE_RELS}
              value={rel}
              aria-label="Relation"
              className="h-7 text-2xs grow"
              onChange={(e) => {
                setRel(e.target.value as EdgeRel);
              }}
            />
            <IconButton label="Cancel" size="sm" onClick={() => { setAdding(false); }}>
              <X size={13} strokeWidth={1.5} />
            </IconButton>
          </div>
          <NodePicker nodes={nodes} exclude={linked} onPick={link} autoFocus />
          {SYMMETRIC_RELS.has(rel) && (
            <p className="text-2xs text-ink-faint">
              Symmetric — stored once, shown on both nodes.
            </p>
          )}
        </div>
      )}

      {connections.length === 0 && !adding ? (
        <p className="text-xs text-ink-faint py-1">
          Nothing links here yet. A node with no edges is a note in a drawer.
        </p>
      ) : (
        <ul className="flex flex-col">
          {connections.map(({ edge, other, otherId, inbound }) => {
            const Icon = other ? TYPE_META[other.type].icon : Unlink;
            const symmetric = SYMMETRIC_RELS.has(edge.rel);
            return (
              <li
                key={edge.id}
                className="group flex items-center gap-2.5 min-h-8 py-1 border-b border-hair last:border-0"
              >
                <span
                  className={cx(
                    'shrink-0 w-[11ch] truncate text-2xs',
                    edge.confidence === 'inferred' ? 'text-ink-faint italic' : 'text-ink-lo',
                  )}
                  title={
                    edge.confidence === 'inferred'
                      ? 'Inferred during the migration — check it'
                      : undefined
                  }
                >
                  {symmetric || !inbound ? EDGE_LABELS[edge.rel] : `← ${EDGE_LABELS[edge.rel]}`}
                </span>

                <Icon size={13} strokeWidth={1.5} className="shrink-0 text-ink-faint" aria-hidden />
                {other?.areas[0] && <AreaDot area={other.areas[0]} size={5} />}

                {other ? (
                  <button
                    type="button"
                    onClick={() => { openNode(other.id); }}
                    className="truncate text-sm text-ink-hi grow text-left hover:text-accent transition-colors duration-(--duration-micro)"
                  >
                    {other.title}
                  </button>
                ) : (
                  <span className="truncate text-sm text-ink-faint grow" title={otherId}>
                    missing node
                  </span>
                )}

                <IconButton
                  label={`Unlink ${other?.title ?? otherId}`}
                  size="sm"
                  className="shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={() => {
                    deleteEdge.mutate(edge.id, {
                      onSuccess: () => {
                        toastUndo('Unlinked', () => {
                          createEdge.mutate({ from: edge.from, to: edge.to, rel: edge.rel });
                        });
                      },
                    });
                  }}
                >
                  <Unlink size={12} strokeWidth={1.5} />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-col gap-2 border-t border-hair pt-3">
        <h4 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          Explicit backlinks
          <span className="tnum ml-2 font-mono text-ink-faint">{backlinks.length}</span>
        </h4>
        {backlinks.length === 0 ? (
          <p className="text-xs text-ink-faint">No incoming notes link here yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {backlinks.map((backlink) => (
              <li key={backlink.node.id} className="rounded-xs border border-hair bg-inset/45 p-2.5">
                <button
                  type="button"
                  onClick={() => {
                    openNode(backlink.node.id);
                  }}
                  className="text-left text-xs font-medium text-ink-hi hover:text-accent"
                >
                  {backlink.node.title}
                </button>
                {backlink.excerpt && (
                  <p className="mt-1 text-xs leading-relaxed text-ink-lo">{backlink.excerpt}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-hair pt-3">
        <h4 className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
          Unlinked mentions
          <span className="tnum ml-2 font-mono text-ink-faint">{mentions.length}</span>
        </h4>
        {mentions.length === 0 ? (
          <p className="text-xs text-ink-faint">No plain-text mentions need linking.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {mentions.map((mention) => (
              <li key={mention.node.id} className="rounded-xs border border-dashed border-hair p-2.5">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      openNode(mention.node.id);
                    }}
                    className="min-w-0 truncate text-left text-xs font-medium text-ink-hi hover:text-accent"
                  >
                    {mention.node.title}
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0"
                    disabled={converting !== null}
                    onClick={() => {
                      void convertMention(mention);
                    }}
                  >
                    {converting === mention.node.id ? 'Linking…' : 'Convert to link'}
                  </Button>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-ink-lo">{mention.excerpt}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
