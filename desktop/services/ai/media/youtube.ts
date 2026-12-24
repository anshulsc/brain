import { PAGE_TEXT_LIMIT } from './page.js';
import type { AiPage } from '../../../../shared/ipc/ai.js';

/**
 * YouTube, read properly. Its pages are drawn by script, so the visible HTML holds
 * no video list at all — but the data the script draws from is embedded in the page
 * as JSON, and that is what this reads: every video of a playlist, or one video's
 * title, channel, length and description.
 */
export type YouTubeTarget = { kind: 'playlist' | 'video'; id: string; url: string };

export function youtubeTarget(address: string): YouTubeTarget | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const id = (value: string | null | undefined): string => (value && /^[\w-]{6,64}$/.test(value) ? value : '');
  if (host === 'youtu.be') {
    const video = id(url.pathname.slice(1));
    return video ? { kind: 'video', id: video, url: `https://www.youtube.com/watch?v=${video}&hl=en` } : null;
  }
  if (host !== 'youtube.com') return null;
  const list = id(url.searchParams.get('list'));
  const video = id(url.searchParams.get('v') ?? /^\/(?:shorts|live|embed)\/([\w-]+)/.exec(url.pathname)?.[1]);
  // A video opened inside a playlist is still that video; the bare playlist page is the list.
  if (video) return { kind: 'video', id: video, url: `https://www.youtube.com/watch?v=${video}&hl=en` };
  return list ? { kind: 'playlist', id: list, url: `https://www.youtube.com/playlist?list=${list}&hl=en` } : null;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The object literal assigned after `marker` in a page's script, or null. */
export function embeddedJson(html: string, marker: string): unknown {
  const at = html.indexOf(marker);
  const start = at < 0 ? -1 : html.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i += 1) {
    const char = html[i];
    if (inString) {
      if (char === '\\') i += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1)) as unknown;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Every value stored under `key`, anywhere in the tree, in document order. */
function collect(tree: unknown, key: string, out: unknown[] = []): unknown[] {
  if (Array.isArray(tree)) for (const item of tree) collect(item, key, out);
  else if (typeof tree === 'object' && tree !== null) {
    for (const [name, value] of Object.entries(tree)) {
      if (name === key) out.push(value);
      collect(value, key, out);
    }
  }
  return out;
}

const runs = (value: unknown): string =>
  str(obj(value).simpleText) || collect(obj(value).runs, 'text').map(str).join('');

interface Entry {
  id: string;
  title: string;
  length: string;
}

function entries(data: unknown): Entry[] {
  // The current layout, then the one before it; YouTube serves either.
  const modern = collect(data, 'lockupViewModel')
    .map(obj)
    .filter((item) => item.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO')
    .map((item) => ({
      id: str(item.contentId),
      title: str(obj(obj(obj(item.metadata).lockupMetadataViewModel).title).content),
      length: str(obj(collect(item.contentImage, 'thumbnailBadgeViewModel')[0]).text),
    }));
  const classic = collect(data, 'playlistVideoRenderer')
    .map(obj)
    .map((item) => ({ id: str(item.videoId), title: runs(item.title), length: runs(item.lengthText) }));
  return (modern.length > 0 ? modern : classic).filter((entry) => entry.id && entry.title);
}

export function readPlaylist(url: string, html: string): AiPage | null {
  const data = embeddedJson(html, 'ytInitialData = ');
  const videos = entries(data);
  if (videos.length === 0) return null;
  const meta = obj(collect(data, 'playlistMetadataRenderer')[0]);
  const header = obj(collect(data, 'playlistHeaderRenderer')[0]);
  const total = Number(runs(header.numVideosText).replace(/[^\d]/g, '')) || videos.length;
  const owner = runs(header.ownerText);
  const lines = videos.map(
    ({ id, title, length }, index) =>
      `${String(index + 1)}. ${title}${length ? ` (${length})` : ''} https://www.youtube.com/watch?v=${id}`,
  );
  // The page carries the first hundred; a longer playlist says how many it is missing.
  const missing = total - videos.length;
  const text = [
    `YouTube playlist${owner ? ` by ${owner}` : ''}: ${String(total)} videos.`,
    ...lines,
    ...(missing > 0 ? [`${String(missing)} more videos are not listed here: the page only carries the first ${String(videos.length)}.`] : []),
  ].join('\n');
  return {
    url,
    title: str(meta.title) || runs(header.title),
    description: str(meta.description),
    text: text.slice(0, PAGE_TEXT_LIMIT * 2),
    truncated: missing > 0 || text.length > PAGE_TEXT_LIMIT * 2,
  };
}

export function readVideo(url: string, html: string): AiPage | null {
  const details = obj(obj(embeddedJson(html, 'ytInitialPlayerResponse = ')).videoDetails);
  const title = str(details.title);
  if (!title) return null;
  const seconds = Number(details.lengthSeconds) || 0;
  const description = str(details.shortDescription);
  const keywords = Array.isArray(details.keywords) ? details.keywords.map(str).filter(Boolean).slice(0, 15) : [];
  const text = [
    `YouTube video by ${str(details.author) || 'an unknown channel'}.`,
    ...(seconds > 0 ? [`Length: ${String(Math.floor(seconds / 60))} min ${String(seconds % 60)} s.`] : []),
    ...(keywords.length > 0 ? [`Keywords: ${keywords.join(', ')}.`] : []),
    'Only the description is available here, not what is said in the video.',
    '',
    description,
  ].join('\n');
  return {
    url,
    title,
    description: description.split('\n')[0] ?? '',
    text: text.slice(0, PAGE_TEXT_LIMIT),
    truncated: text.length > PAGE_TEXT_LIMIT,
  };
}
