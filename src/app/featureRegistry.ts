/**
 * Declarative feature & route manifest — single source of truth for primary
 * destinations, keyboard `G <key>` chords, mobile vs desktop shell visibility,
 * and future feature extensions.
 */
export interface FeatureRouteMeta {
  readonly id: string;
  readonly to: string;
  readonly label: string;
  /** Optional `G <key>` navigation chord letter (lowercase). */
  readonly chord?: string;
  /** Whether the screen appears in the desktop icon rail. */
  readonly inRail: boolean;
  /** Whether the screen appears in the mobile bottom bar. */
  readonly inMobileBar: boolean;
  /** Exact-match nav active highlight. */
  readonly end: boolean;
  /** Restricted to the macOS Electron shell. */
  readonly desktopOnly?: boolean;
}

export const FEATURE_ROUTES: readonly FeatureRouteMeta[] = [
  { id: 'today', to: '/', label: 'Today', chord: 't', inRail: true, inMobileBar: true, end: true },
  { id: 'morning', to: '/morning', label: 'Morning cards', chord: 'm', inRail: true, inMobileBar: true, end: true },
  { id: 'focus', to: '/focus', label: 'Focus', chord: 'f', inRail: true, inMobileBar: true, end: false },
  { id: 'library', to: '/library', label: 'Everything', chord: 'e', inRail: true, inMobileBar: true, end: false },
  { id: 'graph', to: '/graph', label: 'Graph', chord: 'g', inRail: true, inMobileBar: false, end: true },
  { id: 'garden', to: '/garden', label: 'Garden', chord: 'd', inRail: true, inMobileBar: false, end: true },
  { id: 'timeline', to: '/timeline', label: 'Timeline', chord: 'l', inRail: true, inMobileBar: false, end: true },
  { id: 'calendar', to: '/calendar', label: 'Calendar', chord: 'c', inRail: true, inMobileBar: false, end: true, desktopOnly: true },
  { id: 'agents', to: '/agents', label: 'Agent Studio', chord: 'o', inRail: true, inMobileBar: false, end: true, desktopOnly: true },
  { id: 'review', to: '/review', label: 'Review', chord: 'v', inRail: true, inMobileBar: false, end: true },
  { id: 'shared', to: '/shared', label: 'Shared', chord: 's', inRail: true, inMobileBar: false, end: true },
  { id: 'inbox', to: '/inbox', label: 'Inbox', chord: 'i', inRail: false, inMobileBar: false, end: true },
  { id: 'applications', to: '/focus/applications', label: 'Applications', chord: 'a', inRail: false, inMobileBar: false, end: true },
  { id: 'outreach', to: '/focus/professors', label: 'People & Outreach', chord: 'p', inRail: false, inMobileBar: false, end: true },
  { id: 'reading', to: '/focus/reading', label: 'To read', chord: 'r', inRail: false, inMobileBar: false, end: true },
  { id: 'week', to: '/focus/week', label: 'The week', chord: 'w', inRail: false, inMobileBar: false, end: true },
] as const;

export function railFeatureRoutes(isDesktop: boolean): readonly FeatureRouteMeta[] {
  return FEATURE_ROUTES.filter((r) => r.inRail && (!r.desktopOnly || isDesktop));
}

export function mobileFeatureRoutes(): readonly FeatureRouteMeta[] {
  return FEATURE_ROUTES.filter((r) => r.inMobileBar && !r.desktopOnly);
}

export function buildGoToKeymap(): Record<string, { to: string; label: string }> {
  const out: Record<string, { to: string; label: string }> = {};
  for (const route of FEATURE_ROUTES) {
    if (!route.chord) continue;
    out[route.chord] = {
      to: route.to,
      label: route.id === 'focus' ? 'Focus modes' : route.label,
    };
  }
  return out;
}
