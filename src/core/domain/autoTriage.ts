/**
 * Deterministic Inbox Auto-Triage Classifier (FEAT-22).
 *
 * Pure zero-dep URL, identifier (arXiv, DOI, ISBN), screen-context, and
 * keyword rule engine mapping raw capture text into a typed node proposal:
 * `{ type, area, tags, cleanTitle, url?, fields?, confidence, reason }`.
 */
import { extractUrl, recogniseLink, titleFromLink } from '@/core/domain/links';
import type { AreaId, NodeType } from '@/types/node';

export interface CaptureContext {
  sourceApp?: string;
  windowTitle?: string;
  browserUrl?: string;
}

export interface TriageSuggestion {
  type: NodeType;
  area: AreaId;
  tags: string[];
  cleanTitle: string;
  url?: string;
  fields?: Record<string, unknown>;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

const ARXIV_ID_RE = /\barxiv[:\s/]+(\d{4}\.\d{4,5}(?:v\d+)?)\b/i;
const DOI_RE = /\b(?:doi:\s*)?(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i;
const ISBN_RE = /\b(?:isbn(?:[-:]?1[03])?[:\s]*)((?:97[89][-\s]?)?\d{1,5}[-\s]?\d{1,7}[-\s]?\d{1,7}[-\s]?[\dxX])\b/i;

const WINDOW_SUFFIX_RE =
  /\s*(?:[-–—|·]\s*(?:YouTube|GitHub|arXiv(?:\.org)?|Goodreads|IMDb|Google Chrome|Safari|Arc|Firefox|Brave|Notion|Slack|Linear|Semantic Scholar|OpenReview))+$/i;

const PREFIX_CLEAN_RE = /^(?:todo|task|action|fix|idea|note|read|watch|paper|book)\s*:\s*/i;

const ACADEMIC_SOURCE_IDS = new Set([
  'arxiv',
  'openreview',
  'acl',
  'semanticscholar',
  'pwc',
  'journal',
  'doi',
]);

const COURSE_SOURCE_IDS = new Set(['coursera', 'udemy', 'edx', 'nptel']);

const LEARNING_VIDEO_RE = /\b(lecture|course|tutorial|mit\s+\d|stanford|cs\d{2,3}|explained|deep\s+dive|seminar|workshop|talk)\b/i;

function dedupeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = raw.trim().toLowerCase().replace(/^#/, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function extractInlineHashtags(text: string): string[] {
  const tags: string[] = [];
  const re = /(?:^|\s)#([a-z0-9][a-z0-9_-]{1,30})\b/gi;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    if (match[1]) tags.push(match[1].toLowerCase());
    match = re.exec(text);
  }
  return tags;
}

function sanitizeTitle(raw: string, strippedUrl?: string): string {
  let text = raw;
  if (strippedUrl) text = text.replace(strippedUrl, ' ');
  text = text
    .replace(/(?:^|\s)#[a-z0-9][a-z0-9_-]{1,30}\b/gi, ' ')
    .replace(/^\[\s?[xX]?\s?\]\s*/, '')
    .replace(PREFIX_CLEAN_RE, '')
    .replace(WINDOW_SUFFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function inferAreaFromKeywords(text: string, fallback: AreaId = 'admin'): AreaId {
  const lower = text.toLowerCase();
  if (/\b(arxiv|paper|experiment|ablation|dataset|benchmark|theorem|proof|transformer|llm|research|lab|neurips|icml|iclr|cvpr)\b/.test(lower)) {
    return 'research';
  }
  if (/\b(pr|pull request|issue|bug|refactor|deploy|typescript|electron|sqlite|vitest|repo|code|build|api|cli|git|docker|rust|python)\b/.test(lower)) {
    return 'craft';
  }
  if (/\b(phd|application|interview|resume|cv|sop|fellowship|offer|recruiter|job|salary|career|linkedin)\b/.test(lower)) {
    return 'career';
  }
  if (/\b(gym|workout|run|sleep|doctor|dentist|nutrition|protein|meditate|health|stretch|walk)\b/.test(lower)) {
    return 'health';
  }
  if (/\b(invoice|tax|rent|budget|bank|invest|expense|pay|bill|transfer|subscription|finance)\b/.test(lower)) {
    return 'money';
  }
  if (/\b(course|lecture|textbook|study|chapter|flashcard|learn|tutorial|seminar)\b/.test(lower)) {
    return 'learning';
  }
  if (/\b(movie|film|series|documentary|album|music|museum|novel|cinema|podcast)\b/.test(lower)) {
    return 'culture';
  }
  if (/\b(coffee|dinner|1:1|call with|meet with|email\s+[a-z]+|follow up with|mentor|advisor|professor)\b/.test(lower)) {
    return 'people';
  }
  if (/\b(journal|reflect|philosophy|mindset|values|habit|morning|goal)\b/.test(lower)) {
    return 'self';
  }
  return fallback;
}

function detectGitHubShape(url: string): { kind: 'pr' | 'issue' | 'repo'; repo?: string; num?: string } | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'github.com') return null;
    const segs = u.pathname.split('/').filter(Boolean);
    const owner = segs[0];
    const repoName = segs[1];
    if (!owner || !repoName) return null;
    const repo = `${owner}/${repoName}`;
    if ((segs[2] === 'pull' || segs[2] === 'pulls') && segs[3]) {
      return { kind: 'pr', repo, num: segs[3] };
    }
    if (segs[2] === 'issues' && segs[3]) {
      return { kind: 'issue', repo, num: segs[3] };
    }
    return { kind: 'repo', repo };
  } catch {
    return null;
  }
}

/**
 * Deterministically classify a raw capture string (plus optional URL/screen
 * context) into a Brain node suggestion.
 */
export function classifyCapture(
  rawText: string,
  options: { url?: string; context?: CaptureContext } = {},
): TriageSuggestion {
  const text = rawText.trim();
  const inlineTags = extractInlineHashtags(text);
  const detectedUrl = options.url?.trim() || extractUrl(text) || options.context?.browserUrl?.trim();
  const recognised = recognisedLinkSafe(detectedUrl);
  const cleanUrl = recognised?.clean ?? detectedUrl;

  const fallbackWindowTitle = options.context?.windowTitle
    ? sanitizeTitle(options.context.windowTitle)
    : '';
  const cleanedText = sanitizeTitle(text, extractUrl(text));
  const combinedForKeywords = `${cleanedText} ${fallbackWindowTitle}`.trim();

  // 1. Academic paper URLs (arXiv, DOI, OpenReview, Semantic Scholar, journals)
  if (recognised?.source && ACADEMIC_SOURCE_IDS.has(recognised.source.id)) {
    const sourceId = recognised.source.id;
    const fields: Record<string, unknown> = {};
    if (sourceId === 'doi' && recognised.detail) fields.doi = recognised.detail;
    const cleanTitle =
      cleanedText || fallbackWindowTitle || titleFromLink(recognised);
    return {
      type: 'paper',
      area: 'research',
      tags: dedupeTags([sourceId === 'journal' ? 'paper' : sourceId, 'paper', ...inlineTags]),
      cleanTitle,
      ...(cleanUrl ? { url: cleanUrl } : {}),
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      confidence: 'high',
      reason: `${recognised.source.label} paper link`,
    };
  }

  // 2. Bare arXiv or DOI identifier in text (without URL)
  const arxivMatch = ARXIV_ID_RE.exec(text);
  if (arxivMatch?.[1]) {
    const id = arxivMatch[1];
    const cleanTitle = cleanedText || `arXiv:${id}`;
    return {
      type: 'paper',
      area: 'research',
      tags: dedupeTags(['arxiv', 'paper', ...inlineTags]),
      cleanTitle,
      url: cleanUrl ?? `https://arxiv.org/abs/${id}`,
      confidence: 'high',
      reason: `arXiv identifier ${id}`,
    };
  }

  const doiMatch = DOI_RE.exec(text);
  if (doiMatch?.[1]) {
    const doi = doiMatch[1].replace(/[.,;)]+$/, '');
    const cleanTitle = cleanedText || `DOI ${doi}`;
    return {
      type: 'paper',
      area: 'research',
      tags: dedupeTags(['doi', 'paper', ...inlineTags]),
      cleanTitle,
      url: cleanUrl ?? `https://doi.org/${doi}`,
      fields: { doi },
      confidence: 'high',
      reason: `DOI ${doi}`,
    };
  }

  // 3. GitHub PRs, Issues, and Repositories
  if (cleanUrl) {
    const gh = detectGitHubShape(cleanUrl);
    if (gh) {
      if (gh.kind === 'pr' || gh.kind === 'issue') {
        const label = gh.kind === 'pr' ? `PR #${gh.num ?? ''}` : `Issue #${gh.num ?? ''}`;
        const cleanTitle =
          cleanedText || fallbackWindowTitle || `${gh.repo ?? 'GitHub'} ${label}`;
        return {
          type: 'task',
          area: 'craft',
          tags: dedupeTags(['github', gh.kind, ...inlineTags]),
          cleanTitle,
          url: cleanUrl,
          confidence: 'high',
          reason: `GitHub ${gh.kind === 'pr' ? 'pull request' : 'issue'}`,
        };
      }
      const cleanTitle = cleanedText || fallbackWindowTitle || gh.repo || 'GitHub repository';
      return {
        type: 'link',
        area: 'craft',
        tags: dedupeTags(['github', 'repo', ...inlineTags]),
        cleanTitle,
        url: cleanUrl,
        fields: { kind: 'repo', platform: 'GitHub' },
        confidence: 'high',
        reason: 'GitHub repository',
      };
    }
  }

  // 4. YouTube / Vimeo / IMDb / Letterboxd → watch (learning if lecture/tutorial, else culture)
  if (
    recognised?.source &&
    (recognised.source.id === 'youtube' ||
      recognised.source.id === 'vimeo' ||
      recognised.source.id === 'imdb' ||
      recognised.source.id === 'letterboxd')
  ) {
    const isLecture = LEARNING_VIDEO_RE.test(combinedForKeywords);
    const cleanTitle =
      cleanedText || fallbackWindowTitle || titleFromLink(recognised);
    return {
      type: 'watch',
      area: isLecture ? 'learning' : 'culture',
      tags: dedupeTags([
        recognised.source.id,
        ...(isLecture ? ['lecture'] : ['video']),
        ...inlineTags,
      ]),
      cleanTitle,
      ...(cleanUrl ? { url: cleanUrl } : {}),
      fields: { platform: recognised.source.label },
      confidence: 'high',
      reason: `${recognised.source.label} media link`,
    };
  }

  // 5. Books: Goodreads URL or ISBN identifier
  const isbnMatch = ISBN_RE.exec(text);
  if (recognised?.source?.id === 'goodreads' || isbnMatch) {
    const cleanTitle =
      cleanedText ||
      fallbackWindowTitle ||
      (recognised ? titleFromLink(recognised) : `ISBN ${isbnMatch?.[1] ?? ''}`);
    return {
      type: 'book',
      area: inferAreaFromKeywords(combinedForKeywords, 'learning'),
      tags: dedupeTags(['book', ...(isbnMatch ? ['isbn'] : ['goodreads']), ...inlineTags]),
      cleanTitle,
      ...(cleanUrl ? { url: cleanUrl } : {}),
      confidence: 'high',
      reason: isbnMatch ? 'ISBN book identifier' : 'Goodreads book link',
    };
  }

  // 6. Online courses (Coursera / Udemy / edX / NPTEL)
  if (recognised?.source && COURSE_SOURCE_IDS.has(recognised.source.id)) {
    const cleanTitle = cleanedText || fallbackWindowTitle || titleFromLink(recognised);
    return {
      type: 'course',
      area: 'learning',
      tags: dedupeTags(['course', recognised.source.id, ...inlineTags]),
      cleanTitle,
      ...(cleanUrl ? { url: cleanUrl } : {}),
      fields: { platform: recognised.source.label },
      confidence: 'high',
      reason: `${recognised.source.label} course link`,
    };
  }

  // 7. Generic recognised URL
  if (recognised) {
    const type: NodeType = recognised.source?.nodeType ?? 'link';
    const cleanTitle = cleanedText || fallbackWindowTitle || titleFromLink(recognised);
    const area = inferAreaFromKeywords(combinedForKeywords, type === 'paper' ? 'research' : 'learning');
    return {
      type,
      area,
      tags: dedupeTags([
        ...(recognised.source ? [recognised.source.id] : []),
        ...inlineTags,
      ]),
      cleanTitle,
      url: recognised.clean,
      ...(recognised.source
        ? { fields: { kind: recognised.source.kind, platform: recognised.source.label } }
        : {}),
      confidence: recognised.source ? 'medium' : 'low',
      reason: recognised.source ? `${recognised.source.label} link` : 'Web link',
    };
  }

  // 8. Keyword-based text classification (no URL)
  const lower = text.toLowerCase();
  const title = cleanedText || text || fallbackWindowTitle || 'Untitled capture';

  if (/^(?:idea:|what if\b|hypothesis:|concept:)/i.test(text)) {
    return {
      type: 'idea',
      area: inferAreaFromKeywords(combinedForKeywords, 'research'),
      tags: dedupeTags(['idea', ...inlineTags]),
      cleanTitle: title,
      confidence: 'medium',
      reason: 'Idea prefix detected',
    };
  }

  if (/\b(phd\s+application|apply\s+to|fellowship\s+deadline|submit\s+sop)\b/i.test(lower)) {
    return {
      type: 'application',
      area: 'career',
      tags: dedupeTags(['application', ...inlineTags]),
      cleanTitle: title,
      confidence: 'medium',
      reason: 'Application keyword detected',
    };
  }

  if (
    /^(?:todo:|task:|action:|\[\s?\])/.test(lower) ||
    /^(?:fix|ship|send|email|call|buy|pay|book|schedule|review|submit|update|write|finish|prepare|follow\s+up)\b/i.test(
      lower,
    )
  ) {
    return {
      type: 'task',
      area: inferAreaFromKeywords(combinedForKeywords, 'admin'),
      tags: dedupeTags(inlineTags),
      cleanTitle: title,
      confidence: 'medium',
      reason: 'Actionable task phrasing',
    };
  }

  return {
    type: 'note',
    area: inferAreaFromKeywords(combinedForKeywords, 'self'),
    tags: dedupeTags(inlineTags),
    cleanTitle: title,
    confidence: 'low',
    reason: 'General note',
  };
}

function recognisedLinkSafe(url: string | undefined) {
  if (!url) return null;
  return recogniseLink(url);
}
