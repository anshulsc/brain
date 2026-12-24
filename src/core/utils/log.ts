/**
 * The only place console.* is allowed (CLAUDE.md §Code and UI). Everything else routes
 * through here so a future sink — an in-app log panel, a nightly export — has
 * one seam to hook.
 */
const DEV = import.meta.env.DEV;

type Fields = Record<string, unknown>;

 

export const log = {
  debug(msg: string, fields?: Fields): void {
    if (DEV) console.debug(`· ${msg}`, fields ?? '');
  },

  info(msg: string, fields?: Fields): void {
    if (DEV) console.info(`· ${msg}`, fields ?? '');
  },

  warn(msg: string, fields?: Fields): void {
    console.warn(`⚠ ${msg}`, fields ?? '');
  },

  error(msg: string, err?: unknown, fields?: Fields): void {
    console.error(`✕ ${msg}`, err ?? '', fields ?? '');
  },

  /**
   * A document failed validation. It is skipped, not fatal — one malformed row
   * must never blank a whole view (CLAUDE.md §Code and UI).
   */
  badDoc(collection: string, id: string, issue: unknown): void {
    console.warn(`⚠ skipped malformed ${collection}/${id}`, issue);
  },
};
