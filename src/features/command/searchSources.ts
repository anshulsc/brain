import type { AiBridge } from '@/core/desktop/aiBridge';
import type { OrchVaultEntryDetail } from '@/core/desktop/orchestrationBridge';
import { parseSearchQuery, withinEditDistance1 } from '@/core/domain/search';

export interface LocalNotebookDocument {
  name: string;
  title: string;
  text: string;
  updatedAt: number;
}

export interface LocalNotebookHit {
  name: string;
  title: string;
  updatedAt: number;
  snippet: string;
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter(Boolean);
}

function termFrequency(text: string, tokens: readonly string[], term: string): number {
  let count = 0;
  for (const token of tokens) {
    if (token === term || token.startsWith(term)) count += 1;
  }
  if (count > 0) return count;
  if (text.includes(term)) return Math.max(1, text.split(term).length - 1);
  if (term.length < 5) return 0;
  for (const token of tokens) {
    if (token.length >= 4 && withinEditDistance1(term, token)) count += 0.55;
  }
  return count;
}

function snippet(text: string, needles: readonly string[]): string {
  const lower = text.toLowerCase();
  const at = needles.reduce<number>((best, needle) => {
    const found = lower.indexOf(needle);
    return found >= 0 && (best < 0 || found < best) ? found : best;
  }, -1);
  if (at < 0) return '';
  const start = Math.max(0, at - 32);
  const value = text
    .slice(start, start + 140)
    .replace(/\s+/g, ' ')
    .trim();
  return `${start > 0 ? '…' : ''}${value}${start + 140 < text.length ? '…' : ''}`;
}

export function rankLocalNotebookDocuments(
  documents: readonly LocalNotebookDocument[],
  rawQuery: string,
  limit = 20,
): LocalNotebookHit[] {
  const query = parseSearchQuery(rawQuery);
  if (
    query.types.length > 0 ||
    query.excludeTypes.length > 0 ||
    query.areas.length > 0 ||
    query.excludeAreas.length > 0 ||
    query.tags.length > 0 ||
    query.excludeTags.length > 0 ||
    query.statuses.length > 0 ||
    query.excludeStatuses.length > 0 ||
    query.pinned !== undefined ||
    query.archived !== undefined
  )
    return [];
  const positives = [...query.phrases, ...query.terms];
  const excluded = [...query.excludePhrases, ...query.excludeTerms];
  const cap = Math.min(30, Math.max(1, limit));
  const hits: Array<LocalNotebookHit & { score: number }> = [];

  for (const document of documents) {
    const title = document.title.toLowerCase();
    const body = document.text.toLowerCase();
    const titleWords = words(title);
    const bodyWords = words(body);
    if (excluded.some((term) => title.includes(term) || body.includes(term))) continue;

    let score = 0;
    let matched = true;
    for (const phrase of query.phrases) {
      const inTitle = title.includes(phrase);
      const inBody = body.includes(phrase);
      if (!inTitle && !inBody) {
        matched = false;
        break;
      }
      score += (inTitle ? 12 : 0) + (inBody ? 4 : 0);
    }
    if (!matched) continue;
    for (const term of query.terms) {
      const titleTf = termFrequency(title, titleWords, term);
      const bodyTf = termFrequency(body, bodyWords, term);
      if (titleTf + bodyTf <= 0) {
        matched = false;
        break;
      }
      score += titleTf * 4 + bodyTf;
    }
    if (!matched || (positives.length === 0 && excluded.length === 0)) continue;
    if (title.startsWith(positives[0] ?? '')) score += 10;
    hits.push({
      name: document.name,
      title: document.title,
      updatedAt: document.updatedAt,
      snippet: snippet(document.text, positives),
      score,
    });
  }

  return hits
    .sort(
      (a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.title.localeCompare(b.title),
    )
    .slice(0, cap)
    .map((hit) => ({
      name: hit.name,
      title: hit.title,
      updatedAt: hit.updatedAt,
      snippet: hit.snippet,
    }));
}

export async function searchLocalNotebooks(
  bridge: Pick<AiBridge, 'notes'>,
  rawQuery: string,
  limit = 20,
): Promise<LocalNotebookHit[]> {
  const { notes } = await bridge.notes({ op: 'list' });
  const cap = Math.min(30, Math.max(1, limit));
  if (!rawQuery.trim()) {
    return [...notes]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, cap)
      .map((note) => ({
        name: note.name,
        title: note.title,
        updatedAt: note.updatedAt,
        snippet: '',
      }));
  }
  const documents = await Promise.all(
    notes.map(async (note): Promise<LocalNotebookDocument | null> => {
      try {
        const response = await bridge.notes({ op: 'read', name: note.name });
        return {
          name: note.name,
          title: note.title,
          text: response.text ?? '',
          updatedAt: note.updatedAt,
        };
      } catch {
        return null;
      }
    }),
  );
  return rankLocalNotebookDocuments(
    documents.filter((document): document is LocalNotebookDocument => document !== null),
    rawQuery,
    cap,
  );
}

const ROLE_LABEL = {
  user: 'You',
  assistant: 'Assistant',
  system: 'System',
  tool: 'Tool',
} as const;

export function vaultTranscriptMarkdown(detail: OrchVaultEntryDetail): string {
  return [
    detail.workspacePath ? `- **Workspace:** \`${detail.workspacePath}\`` : '',
    detail.branchName ? `- **Branch:** \`${detail.branchName}\`` : '',
    detail.sessionId ? `- **Session ID:** \`${detail.sessionId}\`` : '',
    `- **Messages:** ${String(detail.messageCount)}`,
    '',
    '## Transcript',
    ...detail.turns.flatMap((turn) => ['', `### ${ROLE_LABEL[turn.role]}`, '', turn.text]),
  ]
    .filter((line, index) => line || index >= 3)
    .join('\n');
}
