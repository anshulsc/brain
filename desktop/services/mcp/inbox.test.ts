import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dismissMcpInboxDraft, listMcpInboxDrafts } from './inbox.js';

describe('MCP proposal inbox', () => {
  it('lists valid drafts newest-first and dismisses only strict draft IDs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-mcp-inbox-'));
    try {
      writeFileSync(join(dir, 'draft_abcdef12.json'), JSON.stringify({
        id: 'draft_abcdef12', title: 'First', type: 'note', tags: ['agent'], body: '# First', createdAt: 10,
      }));
      writeFileSync(join(dir, 'draft_abcdef13.json'), JSON.stringify({
        id: 'draft_abcdef13', title: 'Second', type: 'note', tags: [], body: '# Second', createdAt: 20,
      }));
      writeFileSync(join(dir, 'draft_bad.json'), '{}');
      mkdirSync(join(dir, 'draft_abcdef14.json'));
      writeFileSync(join(dir, 'draft_abcdef15.json'), JSON.stringify({
        id: 'different-id', title: 'Mismatch', type: 'note', tags: [], body: 'Bad', createdAt: 30,
      }));

      expect(listMcpInboxDrafts(dir).map((draft) => draft.title)).toEqual(['Second', 'First']);
      expect(() => dismissMcpInboxDraft(dir, '../draft_abcdef12')).toThrow('Invalid');
      expect(dismissMcpInboxDraft(dir, 'draft_abcdef12')).toBe(true);
      expect(dismissMcpInboxDraft(dir, 'draft_abcdef12')).toBe(false);
      expect(listMcpInboxDrafts(dir).map((draft) => draft.title)).toEqual(['Second']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
