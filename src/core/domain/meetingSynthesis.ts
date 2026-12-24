/**
 * Granola-style Meeting & Lecture Copilot synthesis engine (FEAT-25).
 *
 * Pure TypeScript prompt builder, structured Markdown parser, offline fallback
 * synthesizer, and person-node matcher for bot-free meeting notes.
 */
import type { BrainNode, NodeType } from '@/types/node';

export interface MeetingSynthesisInput {
  title: string;
  /** Local date `YYYY-MM-DD`. */
  date: string;
  attendees?: readonly string[];
  /** Human-typed rough bullets — always given highest editorial priority. */
  userBullets: string;
  /** Live or pasted spoken transcript text. */
  transcript: string;
  calendarEventTitle?: string;
  relatedNodes?: readonly { id: string; title: string; type: NodeType }[];
}

export interface MeetingSynthesisPrompt {
  system: string;
  prompt: string;
}

export interface MeetingActionItem {
  id: string;
  title: string;
  owner?: string;
  dueDate?: string;
  completed: boolean;
}

export interface ParsedMeetingSynthesis {
  summary: string;
  decisions: string[];
  actionItems: MeetingActionItem[];
  openQuestions: string[];
  rawMarkdown: string;
}

/**
 * Build a Granola-style system + user prompt that merges human handwritten
 * bullet cues (highest priority) with spoken transcript context into strict
 * Markdown sections (`Summary`, `Key Decisions`, `Action Items`, `Open Questions`).
 */
export function buildMeetingSynthesisPrompt(
  input: MeetingSynthesisInput,
): MeetingSynthesisPrompt {
  const system = [
    'You are an executive research & engineering meeting copilot.',
    'Merge the user’s rough handwritten bullet notes with the spoken transcript into crisp, truthful notes.',
    'Rules:',
    '1. The user’s handwritten bullets have HIGHEST PRIORITY — preserve every point they jotted down and flesh it out with exact details from the transcript.',
    '2. Never invent decisions, dates, or commitments not supported by the bullets or transcript.',
    '3. Output clean Markdown using EXACTLY these four level-2 headings in order:',
    '   ## Summary',
    '   ## Key Decisions',
    '   ## Action Items',
    '   ## Open Questions',
    '4. Under "## Action Items", format each item as a Markdown task checkbox:',
    '   - [ ] <concise actionable task> (@OwnerName) [due: YYYY-MM-DD]',
    '   Omit (@OwnerName) or [due: YYYY-MM-DD] when not explicitly known.',
    '5. Keep prose dense, scannable, and free of filler.',
  ].join('\n');

  const lines: string[] = [
    `# Meeting: ${input.title.trim() || 'Untitled Meeting'}`,
    `Date: ${input.date}`,
  ];

  if (input.calendarEventTitle?.trim()) {
    lines.push(`Calendar event: ${input.calendarEventTitle.trim()}`);
  }
  if (input.attendees && input.attendees.length > 0) {
    lines.push(`Attendees: ${input.attendees.join(', ')}`);
  }
  if (input.relatedNodes && input.relatedNodes.length > 0) {
    lines.push(
      `Related Brain nodes: ${input.relatedNodes.map((n) => `[[${n.title}]] (${n.type})`).join(', ')}`,
    );
  }

  lines.push(
    '',
    '## User Handwritten Bullets (Highest Priority)',
    input.userBullets.trim() || '(none)',
    '',
    '## Spoken Transcript',
    input.transcript.trim() || '(none)',
  );

  return {
    system,
    prompt: lines.join('\n'),
  };
}

const OWNER_PAREN_RE = /\(\s*(?:owner:\s*)?@?([^()]+?)\s*\)/i;
const OWNER_AT_RE = /(?:^|\s)@([a-zA-Z0-9._-]{2,40})\b/;
const DUE_BRACKET_RE = /\[\s*(?:due|by)\s*:\s*(\d{4}-\d{2}-\d{2})\s*\]/i;
const DUE_INLINE_RE = /\b(?:due|by)\s+(\d{4}-\d{2}-\d{2})\b/i;

function parseActionLine(rawLine: string, idx: number): MeetingActionItem | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  let completed = false;
  let body: string;

  const checkboxMatch = /^[-*+]\s*\[([ xX])\]\s*(.+)$/.exec(trimmed);
  if (checkboxMatch) {
    completed = (checkboxMatch[1] ?? '').toLowerCase() === 'x';
    body = (checkboxMatch[2] ?? '').trim();
  } else {
    const bulletMatch = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(trimmed);
    if (!bulletMatch) return null;
    body = (bulletMatch[1] ?? '').trim();
  }

  if (!body || /^none\.?$/i.test(body)) return null;

  let dueDate: string | undefined;
  const dueBracket = DUE_BRACKET_RE.exec(body);
  if (dueBracket?.[1]) {
    dueDate = dueBracket[1];
    body = body.replace(dueBracket[0], ' ');
  } else {
    const dueInline = DUE_INLINE_RE.exec(body);
    if (dueInline?.[1]) {
      dueDate = dueInline[1];
      body = body.replace(dueInline[0], ' ');
    }
  }

  let owner: string | undefined;
  const ownerParen = OWNER_PAREN_RE.exec(body);
  if (ownerParen?.[1]) {
    owner = ownerParen[1].trim();
    body = body.replace(ownerParen[0], ' ');
  } else {
    const ownerAt = OWNER_AT_RE.exec(body);
    if (ownerAt?.[1]) {
      owner = ownerAt[1].trim();
      body = body.replace(ownerAt[0], ' ');
    }
  }

  const title = body.replace(/\s+/g, ' ').replace(/[-–—:]\s*$/, '').trim();
  if (!title) return null;

  return {
    id: `act-${String(idx + 1)}`,
    title,
    ...(owner ? { owner } : {}),
    ...(dueDate ? { dueDate } : {}),
    completed,
  };
}

function parseBulletList(sectionText: string): string[] {
  const out: string[] = [];
  for (const line of sectionText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/.exec(trimmed);
    const content = (match ? match[1] : trimmed)?.trim() ?? '';
    if (!content || /^none\.?$/i.test(content)) continue;
    out.push(content);
  }
  return out;
}

type SectionKey = 'summary' | 'decisions' | 'actions' | 'questions' | 'other';

function classifyHeading(heading: string): SectionKey {
  const lower = heading.trim().toLowerCase();
  if (lower.includes('summary') || lower.includes('overview')) return 'summary';
  if (lower.includes('decision')) return 'decisions';
  if (lower.includes('action') || lower.includes('next step') || lower.includes('todo')) {
    return 'actions';
  }
  if (lower.includes('question') || lower.includes('follow-up') || lower.includes('open')) {
    return 'questions';
  }
  return 'other';
}

/**
 * Parse synthesized meeting Markdown into structured Summary, Key Decisions,
 * Action Items (with optional owner & due date), and Open Questions.
 */
export function parseMeetingSynthesis(markdown: string): ParsedMeetingSynthesis {
  const sections: Record<SectionKey, string[]> = {
    summary: [],
    decisions: [],
    actions: [],
    questions: [],
    other: [],
  };

  let current: SectionKey = 'summary';
  for (const line of markdown.split('\n')) {
    const headingMatch = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    if (headingMatch?.[1]) {
      const next = classifyHeading(headingMatch[1]);
      if (next !== 'other') {
        current = next;
        continue;
      }
    }
    sections[current].push(line);
  }

  const summary = sections.summary.join('\n').trim();
  const decisions = parseBulletList(sections.decisions.join('\n'));

  const actionItems: MeetingActionItem[] = [];
  for (const line of sections.actions) {
    const item = parseActionLine(line, actionItems.length);
    if (item) actionItems.push(item);
  }

  const openQuestions = parseBulletList(sections.questions.join('\n'));

  return {
    summary,
    decisions,
    actionItems,
    openQuestions,
    rawMarkdown: markdown.trim(),
  };
}

/**
 * Deterministic offline synthesis fallback when no cloud/local LLM is available.
 * Preserves all user bullets, extracts obvious decisions/actions/questions, and
 * formats the same structured 4-section Markdown output.
 */
export function buildLocalFallbackSynthesis(
  input: MeetingSynthesisInput,
): ParsedMeetingSynthesis {
  const bulletLines = input.userBullets
    .split('\n')
    .map((l) => l.trim().replace(/^[-*+]\s*/, ''))
    .filter(Boolean);

  const transcriptLines = input.transcript
    .split(/(?<=[.!?])\s+|\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const decisions: string[] = [];
  const actions: string[] = [];
  const questions: string[] = [];
  const summaryBits: string[] = [];

  for (const line of [...bulletLines, ...transcriptLines]) {
    if (/^(?:\[\s?\]|todo:|action:)/i.test(line) || /\b(?:need to|will send|follow up|action item)\b/i.test(line)) {
      const clean = line.replace(/^(?:\[\s?\]|todo:|action:)\s*/i, '').trim();
      if (clean && !actions.includes(clean)) actions.push(clean);
    } else if (/^(?:decided|decision:|agreed)/i.test(line) || /\bwe decided\b/i.test(line)) {
      const clean = line.replace(/^decision:\s*/i, '').trim();
      if (clean && !decisions.includes(clean)) decisions.push(clean);
    } else if (line.endsWith('?')) {
      if (!questions.includes(line)) questions.push(line);
    } else if (summaryBits.length < 6) {
      summaryBits.push(line);
    }
  }

  const summaryText =
    summaryBits.length > 0
      ? summaryBits.join(' ')
      : `Notes from ${input.title.trim() || 'meeting'} on ${input.date}.`;

  const md = [
    '## Summary',
    summaryText,
    '',
    '## Key Decisions',
    ...(decisions.length > 0 ? decisions.map((d) => `- ${d}`) : ['- None recorded']),
    '',
    '## Action Items',
    ...(actions.length > 0 ? actions.map((a) => `- [ ] ${a}`) : ['- None recorded']),
    '',
    '## Open Questions',
    ...(questions.length > 0 ? questions.map((q) => `- ${q}`) : ['- None recorded']),
  ].join('\n');

  return parseMeetingSynthesis(md);
}

/**
 * Match existing Brain `person` nodes referenced in attendees, bullets, or
 * transcript so MeetingCopilot can auto-link people on save.
 */
export function matchMeetingPeople(
  text: string,
  attendees: readonly string[],
  nodes: readonly BrainNode[],
): BrainNode[] {
  const haystack = `${attendees.join(' ')} ${text}`.toLowerCase();
  if (!haystack.trim()) return [];

  const matched: BrainNode[] = [];
  for (const node of nodes) {
    if (node.archived || node.type !== 'person') continue;
    const name = node.title.trim().toLowerCase();
    if (name.length < 3) continue;
    if (haystack.includes(name)) {
      matched.push(node);
    }
  }
  return matched.sort((a, b) => a.title.localeCompare(b.title));
}
