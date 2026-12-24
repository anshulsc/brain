import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { array, number, object, string } from 'zod';
import type { OrchMcpInboxDraft } from '../../../shared/ipc/orchestration.js';

const DRAFT_ID_RE = /^draft_[a-f0-9-]{8,36}$/;

const draftSchema = object({
  id: string().regex(DRAFT_ID_RE),
  title: string().trim().min(1).max(200),
  type: string().trim().min(1).max(40),
  tags: array(string().trim().min(1).max(60)).max(12),
  body: string().min(1).max(32_000),
  createdAt: number().int().nonnegative(),
});

export function listMcpInboxDrafts(inboxDir: string): OrchMcpInboxDraft[] {
  const dir = resolve(inboxDir);
  if (!existsSync(dir)) return [];
  const drafts: OrchMcpInboxDraft[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -'.json'.length);
    if (!DRAFT_ID_RE.test(id)) continue;
    try {
      const parsed = draftSchema.safeParse(JSON.parse(readFileSync(join(dir, entry.name), 'utf8')) as unknown);
      if (parsed.success && parsed.data.id === id) drafts.push(parsed.data);
    } catch {
      continue;
    }
  }
  return drafts.sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
}

export function dismissMcpInboxDraft(inboxDir: string, draftId: string): boolean {
  if (!DRAFT_ID_RE.test(draftId)) throw new Error('Invalid MCP inbox draft ID.');
  const file = join(resolve(inboxDir), `${draftId}.json`);
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}
