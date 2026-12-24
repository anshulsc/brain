/**
 * Link source recognition.
 *
 * A URL in the sheet was a blue string and nothing more. Here a URL knows where
 * it came from: YouTube, X, Substack, arXiv, GitHub, a university page. That
 * buys three things — a legible badge instead of a 90-character hostname, a
 * sensible default for `link.kind` and `fields.platform` at capture time, and a
 * suggested *node type* (an arXiv link wants to be a `paper`, not a `link`).
 *
 * No network calls: everything is derived from the URL itself. Fetching an
 * oEmbed title would need a server, and there is no server (ARCHITECTURE.md §1).
 *
 * Colour is deliberately absent. Colour encodes life area and nothing else
 * (DATAMODEL.md §2), so a source is carried by its icon and its word.
 */
import {
  Atom,
  BookText,
  Code,
  FileSearch,
  GraduationCap,
  Headphones,
  Landmark,
  MessagesSquare,
  MonitorPlay,
  Newspaper,
  Popcorn,
  Rss,
  Users,
  type LucideIcon,
} from 'lucide-react';

import type { NodeType } from '@/types/node';

/** The `link.fields.kind` vocabulary (src/lib/schema.ts). */
export type LinkKind = 'video' | 'article' | 'podcast' | 'thread' | 'repo' | 'channel' | 'other';

export interface LinkSource {
  id: string;
  /** What a human calls it. Goes in the badge and into `fields.platform`. */
  label: string;
  icon: LucideIcon;
  /** Default for `link.fields.kind` when the link is promoted to a node. */
  kind: LinkKind;
  /** What this URL most likely *is*. arXiv is a paper, not a link. */
  nodeType?: NodeType;
}

export interface RecognisedLink {
  /** The URL exactly as stored. */
  url: string;
  /** Same URL with tracking parameters removed — what we open and copy. */
  clean: string;
  /** Hostname without `www.`, the fallback badge text. */
  host: string;
  /** Null when nothing matched; the host still renders. */
  source: LinkSource | null;
  /** A handle, id or repo path pulled out of the URL. `@veritasium`, `2401.01234`. */
  detail?: string;
}

/* ── The catalogue ─────────────────────────────────────────────────────────
   Ordered: the first matcher wins, so put the specific before the general
   (Substack's own domain before the `*.substack.com` wildcard, arXiv before
   the generic academic fallback). */

const S = {
  youtube: { id: 'youtube', label: 'YouTube', icon: MonitorPlay, kind: 'video' },
  x: { id: 'x', label: 'X', icon: MessagesSquare, kind: 'thread' },
  substack: { id: 'substack', label: 'Substack', icon: Newspaper, kind: 'article' },
  medium: { id: 'medium', label: 'Medium', icon: BookText, kind: 'article' },
  arxiv: { id: 'arxiv', label: 'arXiv', icon: FileSearch, kind: 'article', nodeType: 'paper' },
  openreview: {
    id: 'openreview',
    label: 'OpenReview',
    icon: FileSearch,
    kind: 'article',
    nodeType: 'paper',
  },
  acl: { id: 'acl', label: 'ACL Anthology', icon: FileSearch, kind: 'article', nodeType: 'paper' },
  scholar: { id: 'scholar', label: 'Scholar', icon: GraduationCap, kind: 'other' },
  semanticscholar: {
    id: 'semanticscholar',
    label: 'Semantic Scholar',
    icon: FileSearch,
    kind: 'article',
    nodeType: 'paper',
  },
  pwc: { id: 'pwc', label: 'Papers with Code', icon: Code, kind: 'article', nodeType: 'paper' },
  journal: { id: 'journal', label: 'Journal', icon: Atom, kind: 'article', nodeType: 'paper' },
  doi: { id: 'doi', label: 'DOI', icon: Atom, kind: 'article', nodeType: 'paper' },
  github: { id: 'github', label: 'GitHub', icon: Code, kind: 'repo' },
  huggingface: { id: 'huggingface', label: 'Hugging Face', icon: Code, kind: 'repo' },
  reddit: { id: 'reddit', label: 'Reddit', icon: Users, kind: 'thread' },
  hn: { id: 'hn', label: 'Hacker News', icon: Users, kind: 'thread' },
  stackoverflow: { id: 'stackoverflow', label: 'Stack Overflow', icon: Code, kind: 'thread' },
  wikipedia: { id: 'wikipedia', label: 'Wikipedia', icon: BookText, kind: 'article' },
  spotify: { id: 'spotify', label: 'Spotify', icon: Headphones, kind: 'podcast' },
  applePodcasts: { id: 'applePodcasts', label: 'Apple Podcasts', icon: Headphones, kind: 'podcast' },
  vimeo: { id: 'vimeo', label: 'Vimeo', icon: MonitorPlay, kind: 'video' },
  imdb: { id: 'imdb', label: 'IMDb', icon: Popcorn, kind: 'other', nodeType: 'watch' },
  letterboxd: { id: 'letterboxd', label: 'Letterboxd', icon: Popcorn, kind: 'other' },
  goodreads: { id: 'goodreads', label: 'Goodreads', icon: BookText, kind: 'other' },
  coursera: {
    id: 'coursera',
    label: 'Coursera',
    icon: GraduationCap,
    kind: 'video',
    nodeType: 'course',
  },
  udemy: { id: 'udemy', label: 'Udemy', icon: GraduationCap, kind: 'video', nodeType: 'course' },
  edx: { id: 'edx', label: 'edX', icon: GraduationCap, kind: 'video', nodeType: 'course' },
  nptel: { id: 'nptel', label: 'NPTEL', icon: GraduationCap, kind: 'video', nodeType: 'course' },
  linkedin: { id: 'linkedin', label: 'LinkedIn', icon: Users, kind: 'other' },
  notion: { id: 'notion', label: 'Notion', icon: BookText, kind: 'article' },
  drive: { id: 'drive', label: 'Google Drive', icon: BookText, kind: 'other' },
  overleaf: { id: 'overleaf', label: 'Overleaf', icon: BookText, kind: 'other' },
  university: { id: 'university', label: 'University', icon: Landmark, kind: 'other' },
  rss: { id: 'rss', label: 'Feed', icon: Rss, kind: 'article' },
} as const satisfies Record<string, LinkSource>;

type Matcher = (u: URL) => RecognisedLink['detail'] | boolean;

interface Rule {
  source: LinkSource;
  /** Matches on the *hostname*: exact, or a leading `.` for "any subdomain of". */
  hosts: readonly string[];
  /** Optional extra narrowing plus the detail string. `false` rejects. */
  match?: Matcher;
}

const seg = (u: URL, i: number): string | undefined => u.pathname.split('/').filter(Boolean)[i];

const RULES: readonly Rule[] = [
  {
    source: S.youtube,
    hosts: ['youtube.com', 'm.youtube.com', 'youtu.be', 'music.youtube.com'],
    match: (u) => {
      if (u.hostname.endsWith('youtu.be')) return seg(u, 0);
      const handle = seg(u, 0);
      if (handle?.startsWith('@')) return handle;
      if (handle === 'playlist') return 'playlist';
      if (handle === 'channel' || handle === 'c' || handle === 'user') return seg(u, 1);
      return u.searchParams.get('v') ?? undefined;
    },
  },
  {
    source: S.x,
    hosts: ['twitter.com', 'x.com', 'mobile.twitter.com', 'nitter.net'],
    match: (u) => {
      const handle = seg(u, 0);
      return handle && handle !== 'i' && handle !== 'search' ? `@${handle}` : undefined;
    },
  },
  { source: S.substack, hosts: ['substack.com', '.substack.com'], match: (u) => subdomain(u) },
  { source: S.medium, hosts: ['medium.com', '.medium.com'] },
  {
    source: S.arxiv,
    hosts: ['arxiv.org', 'export.arxiv.org', 'browse.arxiv.org'],
    match: (u) => {
      const m = /(\d{4}\.\d{4,5})(v\d+)?/.exec(u.pathname);
      return m?.[1] ? `arXiv:${m[1]}` : undefined;
    },
  },
  { source: S.openreview, hosts: ['openreview.net'] },
  { source: S.acl, hosts: ['aclanthology.org', 'aclweb.org', '.aclweb.org'] },
  { source: S.scholar, hosts: ['scholar.google.com', 'scholar.google.co.in'] },
  { source: S.semanticscholar, hosts: ['semanticscholar.org', '.semanticscholar.org'] },
  { source: S.pwc, hosts: ['paperswithcode.com'] },
  {
    source: S.journal,
    hosts: [
      'nature.com',
      'science.org',
      'sciencedirect.com',
      'ieeexplore.ieee.org',
      'link.springer.com',
      'dl.acm.org',
      'pubmed.ncbi.nlm.nih.gov',
      'biorxiv.org',
      'plos.org',
      '.plos.org',
      'jmlr.org',
      'proceedings.mlr.press',
      'neurips.cc',
      '.neurips.cc',
    ],
  },
  { source: S.doi, hosts: ['doi.org', 'dx.doi.org'], match: (u) => u.pathname.replace(/^\//, '') },
  {
    source: S.github,
    hosts: ['github.com', 'gist.github.com', 'raw.githubusercontent.com'],
    match: (u) => {
      const owner = seg(u, 0);
      const repo = seg(u, 1);
      return owner && repo ? `${owner}/${repo}` : owner;
    },
  },
  { source: S.huggingface, hosts: ['huggingface.co'] },
  {
    source: S.reddit,
    hosts: ['reddit.com', '.reddit.com'],
    match: (u) => (seg(u, 0) === 'r' ? `r/${seg(u, 1) ?? ''}` : undefined),
  },
  { source: S.hn, hosts: ['news.ycombinator.com'] },
  { source: S.stackoverflow, hosts: ['stackoverflow.com', '.stackexchange.com'] },
  { source: S.wikipedia, hosts: ['wikipedia.org', '.wikipedia.org', 'en.m.wikipedia.org'] },
  {
    source: S.spotify,
    hosts: ['open.spotify.com', 'spotify.com'],
    match: (u) => (seg(u, 0) === 'episode' || seg(u, 0) === 'show' ? seg(u, 0) : undefined),
  },
  { source: S.applePodcasts, hosts: ['podcasts.apple.com'] },
  { source: S.vimeo, hosts: ['vimeo.com', 'player.vimeo.com'] },
  { source: S.imdb, hosts: ['imdb.com', '.imdb.com'] },
  { source: S.letterboxd, hosts: ['letterboxd.com'] },
  { source: S.goodreads, hosts: ['goodreads.com', '.goodreads.com'] },
  { source: S.coursera, hosts: ['coursera.org', '.coursera.org'] },
  { source: S.udemy, hosts: ['udemy.com', '.udemy.com'] },
  { source: S.edx, hosts: ['edx.org', '.edx.org'] },
  { source: S.nptel, hosts: ['nptel.ac.in', '.nptel.ac.in'] },
  { source: S.linkedin, hosts: ['linkedin.com', '.linkedin.com'] },
  { source: S.notion, hosts: ['notion.so', '.notion.so', 'notion.site', '.notion.site'] },
  { source: S.drive, hosts: ['drive.google.com', 'docs.google.com'] },
  { source: S.overleaf, hosts: ['overleaf.com', '.overleaf.com'] },
  { source: S.rss, hosts: ['feedly.com', 'rsshub.app'] },
];

/** `foo.substack.com` → `foo`. The publication is the interesting half. */
function subdomain(u: URL): string | undefined {
  const parts = bareHost(u).split('.');
  return parts.length > 2 ? parts[0] : undefined;
}

/** Hostname without `www.`. Matching happens against this, so a rule listing
 *  `nature.com` also catches `www.nature.com` — which is how the URLs are
 *  actually pasted. */
const bareHost = (u: URL): string => u.hostname.toLowerCase().replace(/^www\./, '');

/** Query parameters that carry an analytics campaign and no meaning. */
const JUNK_PARAMS = /^(utm_|fbclid|gclid|mc_[ce]id|igshid|si$|ref_src|ref_url|_ga$|s$|t$)/;

function hostMatches(hostname: string, pattern: string): boolean {
  return pattern.startsWith('.') ? hostname.endsWith(pattern) : hostname === pattern;
}

/**
 * Academic institutions are open-ended — there is no list of every university
 * domain, and the professor rows in the workbook link to a dozen of them. The
 * TLD is the signal: `.edu`, `.ac.uk`, `.edu.au`, `.ac.in`.
 */
const ACADEMIC_TLD = /(^|\.)(edu|ac\.[a-z]{2}|edu\.[a-z]{2}|uni-[a-z]+\.de|ethz\.ch|epfl\.ch)$/;

/** Any `scheme:` at the front. A bare `example.com/x` has none and gets https
 *  prepended; `mailto:` and `javascript:` have one and are rejected outright
 *  rather than mangled into `https://mailto:…`. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A bare `example.com/x` gets `https://` prepended; a URL with some other
 *  scheme already on it (`mailto:`, `javascript:`) is rejected outright
 *  rather than mangled into `https://mailto:…`. Null for anything that does
 *  not parse, or parses to something other than http(s). */
function parseAbsoluteUrl(trimmed: string): URL | null {
  if (HAS_SCHEME.test(trimmed) && !/^https?:\/\//i.test(trimmed)) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
}

/** Strips tracking params from `u` in place and returns the resulting string. */
function cleanUrl(u: URL): string {
  for (const key of [...u.searchParams.keys()]) {
    if (JUNK_PARAMS.test(key)) u.searchParams.delete(key);
  }
  return u.toString().replace(/\?$/, '');
}

/** First catalogue rule whose host and optional extra matcher both accept. */
function matchCatalogue(u: URL, host: string): { source: LinkSource; detail?: string } | null {
  for (const rule of RULES) {
    if (!rule.hosts.some((h) => hostMatches(host, h))) continue;
    const detail = rule.match?.(u);
    if (detail === false) continue;
    return { source: rule.source, ...(typeof detail === 'string' && detail ? { detail } : {}) };
  }
  return null;
}

/** Returns null for anything that is not a parseable absolute http(s) URL. */
export function recogniseLink(raw: string | undefined): RecognisedLink | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const u = parseAbsoluteUrl(trimmed);
  if (!u) return null;

  const host = bareHost(u);
  const clean = cleanUrl(u);

  const matched = matchCatalogue(u, host);
  if (matched) return { url: trimmed, clean, host, ...matched };

  if (ACADEMIC_TLD.test(host)) {
    return { url: trimmed, clean, host, source: S.university, detail: host };
  }

  return { url: trimmed, clean, host, source: null };
}

/**
 * A capture is a line of text that may contain a URL. Pull the first one out so
 * the triage form can pre-fill the link fields (ADR 0002 §F7 — Vault's capture
 * flow prefills, it does not interrogate).
 */
export function extractUrl(text: string): string | undefined {
  const m = /https?:\/\/[^\s<>"')]+/i.exec(text);
  return m?.[0];
}

/** File extensions and framework noise that are never part of a title. */
const SLUG_NOISE = /\.(html?|php|aspx?|pdf|md)$/i;
/** A slug segment that is an id rather than words: hashes, dates, numbers. */
const SLUG_ID = /^([0-9]+|[0-9a-f]{6,}|v?\d+(\.\d+)*|\d{4}(-\d{2}){0,2})$/i;

/** Segments that are routing furniture. `/watch?v=…` is not called "Watch". */
const ROUTE_WORDS = new Set([
  'watch', 'video', 'videos', 'embed', 'shorts', 'playlist',
  'p', 'post', 'posts', 'blog', 'article', 'articles', 'story', 'stories',
  'status', 'item', 'items', 'view', 'index', 'home', 'page', 'read',
  'abs', 'pdf', 'forum', 'doc', 'docs', 'wiki', 'en', 'www', 'amp', 'html',
  'comments', 'r', 'user', 'users', 'profile', 'channel', 'c', 'show', 'episode',
]);

/**
 * A first guess at what to *call* a link, from the URL alone.
 *
 * A saved link titled `https://astralcodexten.substack.com/p/the-case-against` is
 * a link nobody can scan in a list, and asking for a title before the thing is
 * saved reintroduces exactly the friction capture exists to remove. So the
 * slug becomes a sentence — "The case against" — and it is offered in an
 * editable field rather than committed silently.
 *
 * Deliberately conservative: where the URL carries no words (a YouTube video
 * id, a bare domain) it returns the source and its detail rather than inventing
 * a title, because a wrong title is worse than an honest one.
 */
/** arXiv and DOI already have a canonical name, and it is the id. A repo is
 *  called `owner/name`; a handle is called `@handle`. Undefined for every
 *  other source, which falls through to the slug. */
function canonicalSourceTitle(link: RecognisedLink): string | undefined {
  const id = link.source?.id;
  if (id === 'arxiv' || id === 'doi' || id === 'github' || id === 'x') {
    return link.detail ?? link.host;
  }
  return undefined;
}

/** The last path segment with real words in it, title-cased. Undefined if
 *  every segment is routing furniture or an id. */
function titleFromSlug(segments: readonly string[]): string | undefined {
  for (const raw of [...segments].reverse()) {
    const slug = raw.replace(SLUG_NOISE, '');
    if (!slug || SLUG_ID.test(slug)) continue;
    const words = slug.replace(/[-_+]+/g, ' ').replace(/%20/g, ' ').trim();
    if (words.length < 3 || ROUTE_WORDS.has(words.toLowerCase())) continue;
    const decoded = safeDecode(words);
    return decoded.charAt(0).toUpperCase() + decoded.slice(1);
  }
  return undefined;
}

export function titleFromLink(link: RecognisedLink): string {
  const canonical = canonicalSourceTitle(link);
  if (canonical) return canonical;

  const segments = new URL(link.clean).pathname.split('/').filter(Boolean);
  const slugTitle = titleFromSlug(segments);
  if (slugTitle) return slugTitle;

  // Nothing readable in the path. Name it after where it came from.
  if (link.source && link.detail) return `${link.source.label} · ${link.detail}`;
  return link.source?.label ?? link.host;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
