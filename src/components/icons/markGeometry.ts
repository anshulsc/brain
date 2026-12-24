/**
 * Geometry of the Brain mark: a B drawn as a floor plan, two rooms (the
 * hemispheres) joined by an opening, one of them lit. The only copy:
 * BrandMark.tsx draws it in the app and scripts/gen-icons.mjs renders every
 * icon file from it, so re-run that script after changing anything here.
 */
export const BRAND_MARK = {
  /** Tight bounds of the outline. */
  box: { x: 10, y: 6.6, width: 43.6, height: 51.2 },
  outline:
    'M13.6 6.6H32.8A13.1 13.1 0 0 1 45.02 24.42A2 2 0 0 0 45.81 26.82A16.8 16.8 0 0 1 36.8 57.8H13.6A3.6 3.6 0 0 1 10 54.2V10.2A3.6 3.6 0 0 1 13.6 6.6Z',
  /** The connected counter. Cut from the outline with the even-odd rule. */
  rooms:
    'M18.4 14A1 1 0 0 0 17.4 15V49.4A1 1 0 0 0 18.4 50.4H36.8A9.4 9.4 0 0 0 36.8 31.6H26.1A3.1 3.1 0 0 1 26.1 25.4H32.8A5.7 5.7 0 0 0 32.8 14Z',
  lamp: { x: 36.8, y: 41, r: 5.7 },
  /** Rounded end of the crossbar, which casts the shadow in the app icon. */
  barTip: { x: 26.1, y: 28.5, r: 3.1 },
} as const;
