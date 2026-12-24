import { AgentProgressRing } from '@/components/icons/AgentIcons';
import { AreaDot, PriorityPill, StatusPill } from '@/components/ui/Chip';
import { TypeBadge } from '@/components/ui/TypeBadge';
import { LinkGlyph } from '@/features/links/LinkBadge';
import { AREA_COLOR } from '@/core/domain/areas';
import { openNode } from '@/core/state/ui';
import { cx } from '@/core/utils/cx';
import type { BrainNode } from '@/types/node';

/**
 * One node, one 32px row (DESIGN.md §4 — tables are tight).
 * - Left border accent colored by primary Life Area
 * - TypeBadge carries the category/type icon & label
 * - Title is set at full ink
 * - Tags, priority, progress, and status cleanly spaced
 */
export function NodeRow({ node, onOpen }: { node: BrainNode; onOpen?: (id: string) => void }) {
  const open = onOpen ?? openNode;
  const primaryArea = node.areas[0];

  return (
    <li className="border-b border-hair last:border-0">
      <div
        role="button"
        tabIndex={0}
        onClick={() => { open(node.id); }}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open(node.id);
          }
        }}
        className={cx(
          'group relative flex items-center gap-2.5 min-h-8 py-1.5 px-2.5 -mx-2 rounded-xs',
          'cursor-pointer hover:bg-raised transition-all duration-(--duration-micro)',
          'border-l-2',
        )}
        style={{
          borderLeftColor: primaryArea ? AREA_COLOR[primaryArea] : 'var(--color-hair)',
        }}
      >
        <TypeBadge type={node.type} size="xs" />

        {node.areas.length > 1 && (
          <span className="flex items-center gap-1 shrink-0">
            {node.areas.slice(1, 3).map((a) => (
              <AreaDot key={a} area={a} size={4} />
            ))}
          </span>
        )}

        <span className="truncate text-sm text-ink-hi min-w-0 grow font-medium">
          {node.title}
        </span>

        {node.tags.length > 0 && (
          <span className="hidden xl:flex items-center gap-1 shrink-0">
            {node.tags.slice(0, 2).map((t) => (
              <span key={t} className="text-[10px] font-mono text-ink-faint">
                #{t}
              </span>
            ))}
          </span>
        )}

        {node.summary && (
          <span className="hidden md:block truncate text-xs text-ink-lo max-w-[28ch] shrink-0">
            {node.summary}
          </span>
        )}

        <LinkGlyph url={node.url} />

        {typeof node.progress === 'number' && (
          <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs text-ink-lo tnum">
            <AgentProgressRing
              percent={node.progress * 100}
              tone={node.progress >= 1 ? 'done' : 'working'}
              size={13}
            />
            {Math.round(node.progress * 100)}%
          </span>
        )}

        {node.priority && (
          <span className="shrink-0">
            <PriorityPill priority={node.priority} />
          </span>
        )}

        {node.status && (
          <span className="shrink-0">
            <StatusPill status={node.status} />
          </span>
        )}
      </div>
    </li>
  );
}
