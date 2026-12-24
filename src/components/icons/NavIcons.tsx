import type { ReactNode } from 'react';
import { cx } from '@/core/utils/cx';

/**
 * Brain's destination icons. One grammar, taken from the mark: an open line
 * around a single solid node. The node lights in the accent when its link is
 * the current page (the link needs the `group` class). 24px grid, 1.5 stroke,
 * so they sit beside lucide's utility icons.
 */
export interface NavIconProps {
  size?: number;
  className?: string;
}

function navIcon(node: readonly [x: number, y: number, r: number], line: ReactNode) {
  const [x, y, r] = node;
  return function NavIcon({ size = 24, className }: NavIconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={cx('shrink-0', className)}
      >
        {line}
        <circle
          cx={x}
          cy={y}
          r={r}
          stroke="none"
          className="fill-current transition-colors duration-(--duration-micro) group-aria-[current=page]:fill-accent"
        />
      </svg>
    );
  };
}

/** The day, still open. */
export const TodayIcon = navIcon([12, 12, 2.6], <path d="M9.2 19.5A8 8 0 1 1 14.8 19.5" />);

/** Sunrise over the deck. */
export const MorningIcon = navIcon(
  [12, 11.6, 2.5],
  <path d="M4.75 12a7.25 7.25 0 0 1 14.5 0M3 16H21M6.5 19.75H17.5" />,
);

export const FocusIcon = navIcon(
  [12, 12, 2.6],
  <path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" />,
);

export const LibraryIcon = navIcon(
  [15, 14.75, 2.1],
  <path d="M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM4 9.5H20M10 9.5V20" />,
);

export const GraphIcon = navIcon(
  [12, 5.75, 2.5],
  <>
    <path d="M7.6 15.4L10.9 8.2M8.6 17.7L15.6 16.6M13.2 8L16.6 14" />
    <circle cx={6.5} cy={18} r={2.25} />
    <circle cx={17.8} cy={16.2} r={2.25} />
  </>,
);

export const GardenIcon = navIcon(
  [12, 5.5, 2.4],
  <path d="M12 21V10.5M12 17.5C7.8 17.5 5 15 4.5 10.5C9 10.5 12 13 12 17.5ZM12 15.5C12 12 14.5 9.5 19 9.5C18.7 13.2 16.2 15.5 12 15.5" />,
);

export const TimelineIcon = navIcon(
  [6, 12, 2.6],
  <path d="M6 3.5V20.5M11.5 6H17.5M11.5 12H20.5M11.5 18H15.5" />,
);

export const CalendarIcon = navIcon(
  [17, 17.5, 2.5],
  <path d="M8 3V6.5M16 3V6.5M12.5 20.5H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5.5M4 10H20" />,
);

/** The node is the agent's antenna. */
export const AgentsIcon = navIcon(
  [12, 4.6, 2.1],
  <path d="M12 6.8V9.5M7 9.5H17a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 17v-5A2.5 2.5 0 0 1 7 9.5ZM9.5 13.75v1.5M14.5 13.75v1.5M2 13.5v2M22 13.5v2" />,
);

export const ReviewIcon = navIcon(
  [17.6, 6.2, 2.3],
  <path d="M19 12.5V18.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h5.5M8.75 16.5L11.25 13.25L13.25 15L16.2 9.6" />,
);

/** What two people both hold. */
export const SharedIcon = navIcon(
  [12, 12, 1.9],
  <>
    <circle cx={8.7} cy={12} r={6.7} />
    <circle cx={15.3} cy={12} r={6.7} />
  </>,
);

export const ChatIcon = navIcon(
  [15.3, 10.5, 2.1],
  <path d="M6.5 4.5h11A2.5 2.5 0 0 1 20 7v7a2.5 2.5 0 0 1-2.5 2.5H11.5L7.5 20v-3.5h-1A2.5 2.5 0 0 1 4 14V7a2.5 2.5 0 0 1 2.5-2.5ZM8 10.5H11" />,
);

/** The orb, listening. */
export const HandsFreeIcon = navIcon(
  [12, 12, 2.6],
  <path d="M7.6 16.4a6.2 6.2 0 0 1 0-8.8M16.4 7.6a6.2 6.2 0 0 1 0 8.8M4.6 19.4a10.45 10.45 0 0 1 0-14.8M19.4 4.6a10.45 10.45 0 0 1 0 14.8" />,
);
