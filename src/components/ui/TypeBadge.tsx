import { TYPE_META } from '@/core/domain/nodeMeta';
import { cx } from '@/core/utils/cx';
import type { NodeType } from '@/types/node';

export interface TypeBadgeProps {
  type: NodeType;
  size?: 'xs' | 'sm' | 'md';
  iconOnly?: boolean;
  className?: string;
  onClick?: () => void;
}

/**
 * Visual badge for Node Types ("each thing" in the system).
 * Encodes node category/type by shape, iconography, and structured borders
 * (CLAUDE.md & DATAMODEL.md §2 — type is shape/icon, area is colour).
 */
export function TypeBadge({
  type,
  size = 'sm',
  iconOnly = false,
  className,
  onClick,
}: TypeBadgeProps) {
  const meta = TYPE_META[type];
  const Icon = meta.icon;
  const Tag = onClick ? 'button' : 'span';

  const sizeClasses = {
    xs: 'h-4 px-1 text-[10px] gap-1',
    sm: 'h-5 px-1.5 text-2xs gap-1.5',
    md: 'h-6 px-2 text-xs gap-1.5',
  }[size];

  const iconSizes = {
    xs: 10,
    sm: 12,
    md: 14,
  }[size];

  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={cx(
        'inline-flex items-center justify-center shrink-0 rounded-xs font-mono font-medium',
        'bg-raised/70 border border-hair text-ink-lo tracking-[0.02em]',
        onClick && 'hover:bg-soft hover:text-ink-hi transition-colors duration-(--duration-micro) cursor-pointer',
        // xs is 16px and sm 20px — interactive badges carry the 24px target
        // floor (2.5.8) on an invisible hit ring, not a taller badge.
        onClick && size === 'xs' && 'hit-target [--hit-slop:4px]',
        onClick && size === 'sm' && 'hit-target',
        iconOnly ? (size === 'xs' ? 'size-4' : size === 'sm' ? 'size-5' : 'size-6') : sizeClasses,
        className,
      )}
      title={meta.label}
      aria-label={meta.label}
    >
      <Icon size={iconSizes} strokeWidth={1.5} className="shrink-0 text-ink-lo" aria-hidden />
      {!iconOnly && <span className="truncate">{meta.label}</span>}
    </Tag>
  );
}
