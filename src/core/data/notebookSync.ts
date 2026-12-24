export interface NotebookLink {
  accountUid: string;
  cloudId: string;
  ownerUid: string;
  localName: string;
  revision: number;
}

const STORAGE_KEY = 'brain.notebook-links';

function validLink(value: unknown): value is NotebookLink {
  if (typeof value !== 'object' || value === null) return false;
  const link = value as Record<string, unknown>;
  return (
    typeof link.accountUid === 'string' &&
    typeof link.cloudId === 'string' &&
    typeof link.ownerUid === 'string' &&
    /^[a-z0-9][a-z0-9-]{0,47}$/.test(String(link.localName)) &&
    typeof link.revision === 'number' &&
    Number.isInteger(link.revision) &&
    link.revision > 0
  );
}

function storedLinks(): NotebookLink[] {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('The notebook sync index is invalid.');
  return parsed.filter(validLink);
}

export function listNotebookLinks(accountUid: string): NotebookLink[] {
  return storedLinks().filter((link) => link.accountUid === accountUid);
}

export function notebookLinkForName(accountUid: string, localName: string): NotebookLink | null {
  return listNotebookLinks(accountUid).find((link) => link.localName === localName) ?? null;
}

export function notebookLinkForCloud(accountUid: string, cloudId: string): NotebookLink | null {
  return listNotebookLinks(accountUid).find((link) => link.cloudId === cloudId) ?? null;
}

export function rememberNotebookLink(link: NotebookLink): void {
  const others = storedLinks().filter(
    (current) =>
      current.accountUid !== link.accountUid ||
      (current.cloudId !== link.cloudId && current.localName !== link.localName),
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...others, link]));
}

export function forgetNotebookLink(accountUid: string, localName: string): void {
  const links = storedLinks().filter(
    (link) => link.accountUid !== accountUid || link.localName !== localName,
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify(links));
}

/** A readable, collision-free local filename; never overwrites another note. */
export function availableNotebookName(preferred: string, existing: readonly string[]): string {
  const names = new Set(existing);
  if (!names.has(preferred)) return preferred;
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${String(suffix)}`;
    const candidate = `${preferred.slice(0, 48 - ending.length)}${ending}`;
    if (!names.has(candidate)) return candidate;
  }
}
