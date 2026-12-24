import { Link } from 'react-router-dom';

import { AreaDot } from './Chip';
import { AREA_LABEL } from '@/core/domain/areas';
import type { AreaId } from '@/types/node';

/**
 * One area, one bar, one number — the "by area" row.
 *
 * It was written three times (Command Center, the review, the area page) before
 * it became a component. It is a link because the bar always raised the same
 * question — *what is in there* — and the deep-dive is the answer.
 */
export function AreaBar({
  area,
  count,
  max,
  detail,
  format,
}: {
  area: AreaId;
  count: number;
  /** The largest count in the set, so bars share one scale. */
  max: number;
  /** Title-attribute detail, normally the node titles behind the number. */
  detail?: string;
  /** How to print the number. Defaults to the count itself; the review's time
   *  bars pass `duration` so 145 reads as `2h 25m`. */
  format?: (value: number) => string;
}) {
  return (
    <li>
      <Link
        to={`/area/${area}`}
        title={detail}
        className="flex items-center gap-3 py-1 px-2 -mx-2 rounded-xs hover:bg-raised transition-colors duration-(--duration-micro)"
      >
        <span className="flex items-center gap-2 w-[13ch] shrink-0">
          <AreaDot area={area} size={5} />
          <span className="truncate text-xs text-ink-lo">{AREA_LABEL[area]}</span>
        </span>
        <span className="grow h-1 bg-inset rounded-xs overflow-hidden">
          <span
            className="block h-full rounded-xs"
            style={{
              width: `${String((count / Math.max(max, 1)) * 100)}%`,
              background: `var(--color-area-${area})`,
              opacity: 0.55,
            }}
          />
        </span>
        <span className="tnum font-mono text-2xs text-ink-faint text-right min-w-6">
          {format ? format(count) : count}
        </span>
      </Link>
    </li>
  );
}
