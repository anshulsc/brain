import { cx } from '@/core/utils/cx';
import { BRAND_MARK } from './markGeometry';

const { box, outline, rooms, lamp } = BRAND_MARK;

/**
 * The Brain mark. Always sits beside text that names it, so it stays decorative.
 * `thinking` sends its lamp walking between the two rooms (.lamp-walk in globals.css).
 */
export function BrandMark({ className, thinking = false }: { className?: string; thinking?: boolean }) {
  return (
    <svg
      viewBox={`${String(box.x)} ${String(box.y)} ${String(box.width)} ${String(box.height)}`}
      aria-hidden
      className={cx('shrink-0 text-ink-hi', className)}
    >
      <path d={outline + rooms} fill="currentColor" fillRule="evenodd" />
      <circle cx={lamp.x} cy={lamp.y} r={lamp.r} className={cx('fill-accent', thinking && 'lamp-walk')} />
    </svg>
  );
}
