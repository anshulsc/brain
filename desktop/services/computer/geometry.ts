/** The model points on a 0–1000 grid laid over the screenshot, whatever its pixel size. */
export const GRID = 1000;

/** A grid position as a global display point, for native input. */
export function capturePoint(
  x: number,
  y: number,
  bounds: { x: number; y: number; width: number; height: number },
): { x: number; y: number } {
  return {
    x: bounds.x + (x / GRID) * bounds.width,
    y: bounds.y + (y / GRID) * bounds.height,
  };
}
