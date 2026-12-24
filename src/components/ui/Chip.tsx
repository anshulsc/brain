import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from '@/core/utils/cx';
import { AREA_IDS, type AreaId, type Priority } from '@/types/node';
import { AREA_COLOR, AREA_LABEL } from '@/core/domain/areas';

/** The smallest possible area marker — a 6px dot. Used in the rail, in table
 *  rows, and anywhere a full chip would be noise. */
export function AreaDot({ area, size = 6 }: { area: AreaId; size?: number }) {
  return (
    <span
      role="img"
      aria-label={AREA_LABEL[area]}
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: AREA_COLOR[area] }}
    />
  );
}

export function AreaChip({ area, onClick }: { area: AreaId; onClick?: () => void }) {
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={cx(
        'inline-flex items-center gap-1.5 h-6 px-2 rounded-xs text-2xs',
        'border text-ink-hi',
        onClick && 'transition-colors duration-(--duration-micro) hover:border-soft',
      )}
      style={{
        // Pigments are used as fills at 12–18%, full strength only as an
        // indicator — DESIGN.md §2.
        background: `color-mix(in srgb, ${AREA_COLOR[area]} 14%, transparent)`,
        borderColor: `color-mix(in srgb, ${AREA_COLOR[area]} 28%, transparent)`,
      }}
    >
      <AreaDot area={area} />
      {AREA_LABEL[area]}
    </Tag>
  );
}

/**
 * The one on/off chip. Filters, sorts, area pickers and the source list in the
 * reading queue were seven copies of this markup; they are all this now, so a
 * change to how "selected" reads happens once.
 */
export function ToggleChip({
  on,
  onClick,
  dot,
  icon: Icon,
  count,
  children,
}: {
  on: boolean;
  onClick: () => void;
  /** An area pigment dot before the label. */
  dot?: AreaId;
  /** An icon before the label. */
  icon?: LucideIcon;
  /** A tally after it, in tabular figures. */
  count?: number;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        'press inline-flex items-center gap-1.5 h-6 px-2 rounded-xs border text-2xs shrink-0',
        on
          ? 'border-accent/50 bg-accent-soft text-ink-hi'
          : 'border-hair text-ink-lo hover:border-soft hover:text-ink',
      )}
    >
      {Icon && <Icon size={12} strokeWidth={1.5} className="shrink-0 text-ink-faint" aria-hidden />}
      {dot && <AreaDot area={dot} size={5} />}
      {children}
      {count !== undefined && <span className="tnum font-mono text-ink-faint">{count}</span>}
    </button>
  );
}

/** Pick any number of areas. Every form that makes or edits a node needs this
 *  exact control, so it is one component rather than three near-copies. */
export function AreaPicker({
  value,
  onChange,
}: {
  value: readonly AreaId[];
  onChange: (next: AreaId[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {AREA_IDS.map((a) => (
        <ToggleChip
          key={a}
          on={value.includes(a)}
          dot={a}
          onClick={() => {
            onChange(value.includes(a) ? value.filter((x) => x !== a) : [...value, a]);
          }}
        >
          {AREA_LABEL[a]}
        </ToggleChip>
      ))}
    </div>
  );
}

/** Status reads as a word, with clear neutral border — statuses are per-type
 *  vocabularies and colouring them would collide with the area dimension. */
export function StatusPill({
  status,
  onClick,
}: {
  status: string;
  onClick?: (() => void) | undefined;
}) {
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={cx(
        'inline-flex items-center h-5 px-1.5 rounded-xs bg-inset border border-hair text-2xs text-ink-lo tracking-[0.04em]',
        // h-5 is 20px — the hit ring, not the pill, carries the 24px target floor (2.5.8).
        onClick && 'hit-target hover:border-soft hover:text-ink-hi transition-colors duration-(--duration-micro) cursor-pointer',
      )}
    >
      {status.replace(/_/g, ' ')}
    </Tag>
  );
}

/** Priority indicator: high / medium / low */
export function PriorityPill({
  priority,
  onClick,
}: {
  priority: Priority | undefined;
  onClick?: (() => void) | undefined;
}) {
  const Tag = onClick ? 'button' : 'span';
  const style =
    priority === 'high'
      ? 'border-negative/30 bg-negative/10 text-negative'
      : priority === 'medium'
        ? 'border-warning/30 bg-warning/10 text-warning'
        : 'border-hair bg-inset text-ink-faint';

  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={cx(
        'inline-flex items-center h-5 px-1.5 rounded-xs border text-2xs font-mono uppercase tracking-[0.06em]',
        style,
        onClick && 'hit-target hover:brightness-125 transition-all duration-(--duration-micro) cursor-pointer',
      )}
    >
      {priority}
    </Tag>
  );
}

/** A keyboard hint. Rendered next to the action it triggers, never in a legend
 *  nobody reads. Styled with Orca's crisp tactile keycap finish. */
export function KeyHint({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  return (
    <kbd
      className={cx(
        'inline-grid place-items-center rounded-xs border border-soft/75 bg-raised/85 font-mono text-ink-lo',
        compact ? 'min-w-4.5 h-4.5 px-1 text-[10px]' : 'min-w-5.5 h-5 px-1.5 text-2xs shadow-xs',
      )}
    >
      {children}
    </kbd>
  );
}

/** Platform-aware keyboard shortcut combo (Orca ShortcutKeyCombo pattern). */
export function ShortcutCombo({
  keys,
  compact = false,
  className,
}: {
  keys: readonly string[];
  compact?: boolean;
  className?: string;
}) {
  return (
    <span className={cx('inline-flex shrink-0 items-center gap-0.5', className)}>
      {keys.map((key, idx) => (
        <KeyHint key={`${key}-${String(idx)}`} compact={compact}>
          {key}
        </KeyHint>
      ))}
    </span>
  );
}
