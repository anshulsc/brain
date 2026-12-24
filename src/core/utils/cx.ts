/**
 * Class joiner. Three lines instead of clsx — CLAUDE.md §Code and UI asks for exactly
 * this trade. No tailwind-merge either: conflicting utilities are a code smell
 * to fix at the call site, not to paper over at runtime.
 */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
