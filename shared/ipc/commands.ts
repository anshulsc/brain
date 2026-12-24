export const DESKTOP_COMMAND_CHANNEL = 'brain:desktop-command';
export const DESKTOP_COMMAND_EVENT = 'brain:desktop-command';

export const DESKTOP_ACTIONS = [
  'capture',
  'new-node',
  'palette',
  'settings',
  'shortcuts',
  'assistant',
] as const;

/** The Go menu: ⌘1 through ⌘9 cover the first nine entries. `src/lib/desktop.test.ts`
 *  asserts every route here is one the `G` chord already reaches. */
export const DESKTOP_ROUTES = [
  { to: '/', label: 'Today' },
  { to: '/morning', label: 'Morning Cards' },
  { to: '/focus', label: 'Focus' },
  { to: '/library', label: 'Everything' },
  { to: '/graph', label: 'Graph' },
  { to: '/garden', label: 'Garden' },
  { to: '/timeline', label: 'Timeline' },
  { to: '/review', label: 'Review' },
  { to: '/inbox', label: 'Inbox' },
  { to: '/calendar', label: 'Calendar' },
  { to: '/agents', label: 'Agent Studio' },
] as const;

export type DesktopRoute = (typeof DESKTOP_ROUTES)[number]['to'];
export type DesktopCommand = (typeof DESKTOP_ACTIONS)[number] | `go:${DesktopRoute}`;

export const DESKTOP_COMMANDS: readonly DesktopCommand[] = [
  ...DESKTOP_ACTIONS,
  ...DESKTOP_ROUTES.map(({ to }) => `go:${to}` as const),
];

export function isDesktopCommand(value: unknown): value is DesktopCommand {
  return typeof value === 'string' && DESKTOP_COMMANDS.some((command) => command === value);
}
