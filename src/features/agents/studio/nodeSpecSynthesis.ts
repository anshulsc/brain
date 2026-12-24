import { TYPE_META } from '@/core/domain/nodeMeta';
import type { Edge } from '@/types/edge';
import type { BrainNode } from '@/types/node';

/**
 * Synthesizes a grounded engineering brief from a Brain Knowledge Graph node plus up to 6
 * directly linked neighbor nodes (decisions, specs, tasks, references) to seed Agent Studio.
 */
export function synthesizeNodeAgentSpec(
  node: BrainNode,
  edges: readonly Edge[],
  allNodes: readonly BrainNode[],
): string {
  const byId = new Map(allNodes.map((n) => [n.id, n]));
  const neighborIds = new Set<string>();
  for (const edge of edges) {
    if (edge.from === node.id && edge.to !== node.id) neighborIds.add(edge.to);
    else if (edge.to === node.id && edge.from !== node.id) neighborIds.add(edge.from);
  }
  const neighbors = Array.from(neighborIds)
    .map((id) => byId.get(id))
    .filter((n): n is BrainNode => Boolean(n && !n.archived))
    .slice(0, 6);

  const lines: string[] = [
    `Work on **${node.title}** (${TYPE_META[node.type].label}).`,
  ];
  if (node.summary?.trim()) {
    lines.push('', `Summary: ${node.summary.trim()}`);
  }
  if (node.body?.trim()) {
    lines.push('', node.body.trim().slice(0, 3_200));
  }
  if (node.tags.length > 0) {
    lines.push('', `Tags: ${node.tags.map((t) => `#${t}`).join(' ')}`);
  }

  if (neighbors.length > 0) {
    lines.push('', '## Linked Brain Graph Context');
    for (const rel of neighbors) {
      const snippet = rel.summary?.trim() || rel.body?.trim().slice(0, 240) || '';
      lines.push(
        `- **${rel.title}** (${TYPE_META[rel.type].label})${snippet ? `: ${snippet.replace(/\s+/g, ' ')}` : ''}`,
      );
    }
  }

  lines.push(
    '',
    'Inspect the workspace, implement or refine what is needed, verify with tests/checks, and summarize key decisions cleanly.',
  );

  return lines.join('\n').trim();
}
