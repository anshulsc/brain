/**
 * A sparkline, in about thirty lines of SVG.
 *
 * ADR 0001 §5 declined 116 kB of Recharts for exactly this: a path built from
 * a map and two `Math.min/max` calls, with no axes, no tooltip and no legend
 * imposing a house style on the one screen that most needs to look bespoke.
 *
 * A flat series is drawn along the bottom rather than through the middle —
 * "nothing happened" and "something steady happened" must not look alike.
 */
export function Sparkline({
  values,
  color,
  label,
  height = 32,
  className,
}: {
  values: readonly number[];
  /** Any CSS colour, normally an area pigment. */
  color: string;
  /** Read out instead of the shape, since the shape is decorative to a reader. */
  label: string;
  height?: number;
  className?: string;
}) {
  const w = 100;
  const pad = 2;
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? w / (values.length - 1) : 0;

  const y = (v: number): number => height - pad - (v / max) * (height - pad * 2);
  const points = values.map((v, i) => `${String(i * step)},${String(y(v))}`);
  const line = points.length > 0 ? `M${points.join(' L')}` : '';
  const area = points.length > 0 ? `${line} L${String(w)},${String(height)} L0,${String(height)} Z` : '';

  return (
    <svg
      viewBox={`0 0 ${String(w)} ${String(height)}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className={className}
      style={{ width: '100%', height }}
    >
      <path d={area} fill={color} opacity={0.12} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
