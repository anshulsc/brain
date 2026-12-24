import { useMemo } from 'react';
import { Plus, Sparkles } from 'lucide-react';

import { AreaDot } from '@/components/ui/Chip';
import { IconButton } from '@/components/ui/Button';
import { useCreateEdge, useDeleteEdge } from '@/core/data/mutations';
import { defaultRel, suggestLinks } from '@/core/domain/graph';
import { similarNodesFor } from '@/core/domain/similarity';
import { openNode } from '@/core/state/ui';
import { haptic, toastError, toastUndo } from '@/core/state/toast';
import { TYPE_META } from '@/core/domain/nodeMeta';
import { edgeId, EDGE_LABELS } from '@/types/edge';
import type { BrainNode } from '@/types/node';

interface FusedSuggestion {
  node: BrainNode;
  reason: string;
  sharedConcepts: string[];
  score: number;
}

const MAX_SUGGESTIONS = 6;

/**
 * "You might want to link these."
 *
 * Fuses deterministic metadata heuristics (shared tag, same institution, same
 * author, same topic) with local BM25/TF-IDF semantic cosine similarity so
 * conceptually related nodes surface even when they share zero tags — with
 * explicit shared concept chips and a 1-click Link button + Undo toast.
 */
export function SuggestedLinks({
  node,
  nodes,
  linked,
}: {
  node: BrainNode;
  nodes: BrainNode[];
  /** Ids already connected — plus the node itself. */
  linked: ReadonlySet<string>;
}) {
  const createEdge = useCreateEdge();
  const deleteEdge = useDeleteEdge();

  const suggestions = useMemo<FusedSuggestion[]>(() => {
    const heuristic = suggestLinks(node, nodes, linked, MAX_SUGGESTIONS);
    const semantic = similarNodesFor(node, nodes, linked, MAX_SUGGESTIONS);

    const fused = new Map<string, FusedSuggestion>();

    for (const item of heuristic) {
      fused.set(item.node.id, {
        node: item.node,
        reason: item.reason,
        sharedConcepts: [],
        score: item.score,
      });
    }

    for (const sim of semantic) {
      const existing = fused.get(sim.node.id);
      // Scale cosine similarity [0, 1] into comparable range with heuristic scores.
      const semanticBoost = sim.score * 6;
      if (existing) {
        existing.score += semanticBoost;
        existing.sharedConcepts = sim.sharedConcepts;
      } else {
        fused.set(sim.node.id, {
          node: sim.node,
          reason: sim.reason,
          sharedConcepts: sim.sharedConcepts,
          score: semanticBoost,
        });
      }
    }

    return [...fused.values()]
      .sort((a, b) => b.score - a.score || a.node.title.localeCompare(b.node.title))
      .slice(0, MAX_SUGGESTIONS);
  }, [node, nodes, linked]);

  if (suggestions.length === 0) return null;

  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-center gap-2 text-2xs uppercase tracking-[0.14em] text-ink-lo border-b border-hair pb-2">
        <Sparkles size={11} strokeWidth={1.5} aria-hidden />
        Might connect
      </h3>

      <ul className="flex flex-col">
        {suggestions.map(({ node: other, reason, sharedConcepts }) => {
          const rel = defaultRel(node.type, other.type);
          const { icon: Icon } = TYPE_META[other.type];
          return (
            <li
              key={other.id}
              className="group flex flex-col gap-1 py-1.5 border-b border-hair last:border-0"
            >
              <div className="flex items-center gap-2.5 min-h-7">
                <Icon size={13} strokeWidth={1.5} aria-hidden className="shrink-0 text-ink-faint" />
                {other.areas[0] && <AreaDot area={other.areas[0]} size={5} />}

                <button
                  type="button"
                  onClick={() => {
                    openNode(other.id);
                  }}
                  className="truncate text-sm text-ink grow text-left hover:text-accent transition-colors duration-(--duration-micro)"
                >
                  {other.title}
                </button>

                {sharedConcepts.length === 0 && (
                  <span
                    className="shrink-0 text-2xs text-ink-faint truncate max-w-[16ch]"
                    title={reason}
                  >
                    {reason}
                  </span>
                )}

                <IconButton
                  label={`Link as "${EDGE_LABELS[rel]}" to ${other.title}`}
                  size="sm"
                  className="shrink-0 hover:text-accent"
                  onClick={() => {
                    createEdge.mutate(
                      { from: node.id, to: other.id, rel },
                      {
                        onSuccess: () => {
                          haptic();
                          const id = edgeId(node.id, rel, other.id);
                          toastUndo(`Linked — ${EDGE_LABELS[rel]}`, () => {
                            deleteEdge.mutate(id);
                          });
                        },
                        onError: () => {
                          toastError('Could not link');
                        },
                      },
                    );
                  }}
                >
                  <Plus size={13} strokeWidth={1.5} />
                </IconButton>
              </div>

              {sharedConcepts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pl-6" title={reason}>
                  {!reason.startsWith('Shared concepts:') && (
                    <span className="text-[10px] text-ink-faint mr-1">{reason}</span>
                  )}
                  {sharedConcepts.map((concept) => (
                    <span
                      key={concept}
                      className="inline-flex items-center h-4 px-1.5 rounded-xs border border-hair bg-inset font-mono text-[10px] text-ink-lo"
                    >
                      {concept}
                    </span>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
