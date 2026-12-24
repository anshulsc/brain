import { serverTimestamp, Timestamp, writeBatch } from 'firebase/firestore';
import { array, object, unknown as zunknown } from 'zod';
import type { ZodType } from 'zod';

import { COLLECTIONS, db, docRef, type CollectionName } from '@/core/data/firestore';
import { BATCH_LIMIT } from '@/core/data/mutations';
import {
  captureSchema,
  eventSchema,
  nodeSchema,
  edgeSchema,
  type CaptureDoc,
  type EdgeDoc,
  type EventDoc,
  type NodeDoc,
} from '@/core/data/schema';
import { parseWikilinks } from '@/core/domain/wikilinks';
import { edgeId } from '@/types/edge';
import { AREA_IDS, NODE_TYPES, STATUS_BY_TYPE, type AreaId, type NodeType } from '@/types/node';

export type ImportFormat = 'brain-json' | 'obsidian' | 'bibtex';
export type ImportConflictStrategy = 'merge' | 'skip';

export interface MarkdownSource {
  path: string;
  content: string;
}

export interface ImportPreview {
  format: ImportFormat;
  nodes: NodeDoc[];
  edges: EdgeDoc[];
  events: EventDoc[];
  captures: CaptureDoc[];
  newNodes: number;
  updatedNodes: number;
  existingIds: string[];
  warnings: string[];
}

export interface ImportWriteResult {
  written: number;
  skipped: number;
  batches: number;
}

const backupShape = object({
  nodes: array(zunknown()),
  edges: array(zunknown()).default([]),
  events: array(zunknown()).default([]),
  captures: array(zunknown()).default([]),
});

const timestampKeys = ['createdAt', 'updatedAt', 'startedAt', 'dueAt', 'completedAt', 'at'] as const;

function timestampShapeValid(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const doc = input as Record<string, unknown>;
  return timestampKeys.every((key) => {
    const value = doc[key];
    return value === undefined || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
  });
}

function parseDocs<T>(
  rows: readonly unknown[],
  schema: ZodType,
  label: string,
  warnings: string[],
  requireTimestamps = true,
): T[] {
  const parsed: T[] = [];
  for (const [index, row] of rows.entries()) {
    const result = schema.safeParse(row);
    if (!result.success || (requireTimestamps && !timestampShapeValid(row))) {
      warnings.push(`${label} ${String(index + 1)} was skipped because it is malformed.`);
      continue;
    }
    parsed.push(result.data as T);
  }
  return parsed;
}

function preview(
  format: ImportFormat,
  documents: Omit<ImportPreview, 'format' | 'newNodes' | 'updatedNodes' | 'existingIds' | 'warnings'>,
  existing: ReadonlySet<string>,
  warnings: string[],
): ImportPreview {
  const updatedNodes = documents.nodes.filter((node) => existing.has(node.id)).length;
  return {
    format,
    ...documents,
    newNodes: documents.nodes.length - updatedNodes,
    updatedNodes,
    existingIds: [...existing],
    warnings,
  };
}

export function parseBrainBackup(input: unknown, existingIds: ReadonlySet<string> = new Set()): ImportPreview {
  const warnings: string[] = [];
  const parsed = backupShape.safeParse(input);
  if (!parsed.success) {
    throw new Error('This is not a Brain JSON backup: nodes, edges, events, or captures have the wrong shape.');
  }
  return preview(
    'brain-json',
    {
      nodes: parseDocs<NodeDoc>(parsed.data.nodes, nodeSchema, 'Node', warnings),
      edges: parseDocs<EdgeDoc>(parsed.data.edges, edgeSchema, 'Edge', warnings),
      events: parseDocs<EventDoc>(parsed.data.events, eventSchema, 'Event', warnings),
      captures: parseDocs<CaptureDoc>(parsed.data.captures, captureSchema, 'Capture', warnings),
    },
    existingIds,
    warnings,
  );
}

function hash(text: string): string {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return (value >>> 0).toString(36);
}

function importId(prefix: string, key: string): string {
  const slug = key
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${prefix}_${slug || 'item'}_${hash(key)}`;
}

function scalar(raw: string): unknown {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    return inner === '' ? [] : inner.split(',').map((entry) => String(scalar(entry)));
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
  return value;
}

export function parseFrontmatter(markdown: string): {
  attributes: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
} {
  const source = markdown.replace(/^\uFEFF/, '');
  if (!/^---\s*(?:\r?\n|$)/.test(source)) {
    return { attributes: {}, body: markdown, hasFrontmatter: false };
  }
  const lines = source.split(/\r?\n/);
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (/^(---|\.\.\.)\s*$/.test(lines[index] ?? '')) {
      end = index;
      break;
    }
  }
  if (end < 0) return { attributes: {}, body: markdown, hasFrontmatter: false };

  const attributes: Record<string, unknown> = {};
  let listKey: string | null = null;
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (item && listKey) {
      const previous = attributes[listKey];
      attributes[listKey] = [...strings(previous), scalar(item[1] ?? '')];
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1] ?? '';
    const value = pair[2] ?? '';
    listKey = value.trim() === '' ? key : null;
    attributes[key] = value.trim() === '' ? [] : scalar(value);
  }
  return { attributes, body: lines.slice(end + 1).join('\n').trim(), hasFrontmatter: true };
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  if (typeof value === 'string') return value.split(',');
  return [];
}

function cleanTags(value: unknown): string[] {
  return [...new Set(strings(value).map((tag) => tag.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))];
}

function nodeTypeFor(value: unknown): NodeType {
  return typeof value === 'string' && (NODE_TYPES as readonly string[]).includes(value)
    ? (value as NodeType)
    : 'note';
}

function areasFor(value: unknown): AreaId[] {
  const areas = strings(value).filter((area): area is AreaId => (AREA_IDS as readonly string[]).includes(area));
  return areas.length > 0 ? [...new Set(areas)] : ['self'];
}

function titleFromMarkdown(source: MarkdownSource, attributes: Record<string, unknown>, body: string): string {
  if (typeof attributes.title === 'string' && attributes.title.trim()) return attributes.title.trim();
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  if (heading) return heading;
  return (source.path.split('/').pop() ?? source.path).replace(/\.(md|markdown)$/i, '') || 'Imported note';
}

function relate(from: string, to: string, at: string): EdgeDoc {
  return {
    id: edgeId(from, 'relates_to', to),
    from,
    to,
    rel: 'relates_to',
    weight: 1,
    confidence: 'explicit',
    createdAt: at,
  };
}

export function parseObsidianMarkdown(
  sources: readonly MarkdownSource[],
  existingNodes: readonly { id: string; title: string }[] = [],
): ImportPreview {
  const warnings: string[] = [];
  const now = new Date().toISOString();
  const nodes: NodeDoc[] = [];
  const edges = new Map<string, EdgeDoc>();
  const ids = new Set<string>();
  const targets = new Map<string, string>();
  const nodesByPath = new Map<string, NodeDoc>();
  for (const node of existingNodes) targets.set(node.title.trim().toLowerCase(), node.id);

  for (const source of sources) {
    if (!/\.(md|markdown)$/i.test(source.path)) {
      warnings.push(`${source.path} was skipped because it is not Markdown.`);
      continue;
    }
    const { attributes, body, hasFrontmatter } = parseFrontmatter(source.content);
    if (source.content.trim().startsWith('---') && !hasFrontmatter) {
      warnings.push(`${source.path} was skipped because its frontmatter is not closed.`);
      continue;
    }
    const type = nodeTypeFor(attributes.type);
    const id = importId('obsidian', source.path);
    if (ids.has(id)) {
      warnings.push(`${source.path} was skipped because its import id is duplicated.`);
      continue;
    }
    ids.add(id);
    const requestedStatus = typeof attributes.status === 'string' ? attributes.status : undefined;
    const status = requestedStatus && (STATUS_BY_TYPE[type] as readonly string[]).includes(requestedStatus)
      ? requestedStatus
      : undefined;
    if (requestedStatus && !status) warnings.push(`${source.path} has an unsupported status; it was left unset.`);
    const title = titleFromMarkdown(source, attributes, body);
    const parsed = nodeSchema.safeParse({
      id,
      type,
      title,
      areas: areasFor(attributes.areas ?? attributes.area),
      tags: cleanTags(attributes.tags),
      ...(typeof attributes.summary === 'string' ? { summary: attributes.summary } : {}),
      ...(body ? { body } : {}),
      ...(status ? { status } : {}),
      source: `obsidian:${source.path}`,
      fields: {},
      pinned: attributes.pinned === true,
      archived: attributes.archived === true,
      createdAt: typeof attributes.created === 'string' && Number.isFinite(Date.parse(attributes.created))
        ? attributes.created
        : now,
      updatedAt: typeof attributes.updated === 'string' && Number.isFinite(Date.parse(attributes.updated))
        ? attributes.updated
        : now,
    });
    if (!parsed.success) {
      warnings.push(`${source.path} was skipped because its metadata is malformed.`);
      continue;
    }
    nodes.push(parsed.data);
    nodesByPath.set(source.path, parsed.data);
    targets.set(title.trim().toLowerCase(), id);
    targets.set(source.path.replace(/\.(md|markdown)$/i, '').toLowerCase(), id);
    targets.set(source.path.split('/').pop()?.replace(/\.(md|markdown)$/i, '').toLowerCase() ?? '', id);
  }

  for (const source of sources) {
    const node = nodesByPath.get(source.path);
    if (!node) continue;
    const body = parseFrontmatter(source.content).body;
    for (const link of parseWikilinks(body)) {
      const targetId = targets.get(link.target.trim().toLowerCase()) ?? (ids.has(link.target) ? link.target : undefined);
      if (!targetId || targetId === node.id) {
        if (!targetId) warnings.push(`${source.path}: [[${link.target}]] did not match an imported or existing node.`);
        continue;
      }
      const edge = relate(node.id, targetId, now);
      edges.set(edge.id, edge);
    }
  }

  return preview(
    'obsidian',
    { nodes, edges: [...edges.values()], events: [], captures: [] },
    new Set(),
    warnings,
  );
}

interface BibEntry {
  kind: string;
  key: string;
  fields: Record<string, string>;
}

function readBibEntries(source: string): { entries: BibEntry[]; malformed: number } {
  const entries: BibEntry[] = [];
  let malformed = 0;
  let cursor = 0;
  while (cursor < source.length) {
    const at = source.indexOf('@', cursor);
    if (at < 0) break;
    const header = /^@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,/.exec(source.slice(at));
    if (!header) {
      cursor = at + 1;
      continue;
    }
    const kind = (header[1] ?? '').toLowerCase();
    const key = header[2] ?? '';
    const open = at + header[0].lastIndexOf('{');
    let depth = 1;
    let quote = false;
    let index = open + 1;
    for (; index < source.length && depth > 0; index += 1) {
      const char = source[index];
      if (char === '"' && source[index - 1] !== '\\') quote = !quote;
      if (quote) continue;
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    if (depth !== 0) {
      malformed += 1;
      break;
    }
    const body = source.slice(open + 1, index - 1);
    const content = body.slice(body.indexOf(',') + 1);
    entries.push({ kind, key, fields: parseBibFields(content) });
    cursor = index;
  }
  return { entries, malformed };
}

function parseBibFields(source: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let cursor = 0;
  while (cursor < source.length) {
    const match = /^\s*,?\s*([A-Za-z][A-Za-z0-9_-]*)\s*=\s*/.exec(source.slice(cursor));
    if (!match) break;
    const name = (match[1] ?? '').toLowerCase();
    cursor += match[0].length;
    const opener = source[cursor];
    let value: string;
    if (opener === '{') {
      let depth = 1;
      let end = cursor + 1;
      for (; end < source.length && depth > 0; end += 1) {
        if (source[end] === '{') depth += 1;
        else if (source[end] === '}') depth -= 1;
      }
      value = source.slice(cursor + 1, end - 1);
      cursor = end;
    } else if (opener === '"') {
      let end = cursor + 1;
      while (end < source.length) {
        if (source[end] === '"' && source[end - 1] !== '\\') break;
        end += 1;
      }
      value = source.slice(cursor + 1, end);
      cursor = end + 1;
    } else {
      const rest = /^([^,\n]+)/.exec(source.slice(cursor));
      value = rest?.[1]?.trim() ?? '';
      cursor += (rest?.[0].length ?? 0);
    }
    fields[name] = value.trim();
  }
  return fields;
}

function bibText(value: string | undefined): string {
  return (value ?? '')
    .replace(/[{}]/g, '')
    .replace(/\\&/g, '&')
    .replace(/\\[_%#]/g, (character) => character.slice(1))
    .replace(/\\[a-zA-Z]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseBibtex(source: string, existingIds: ReadonlySet<string> = new Set()): ImportPreview {
  const warnings: string[] = [];
  const { entries, malformed } = readBibEntries(source);
  if (malformed > 0) warnings.push(`${String(malformed)} unclosed BibTeX entry was skipped.`);
  const nodes: NodeDoc[] = [];
  const ids = new Set<string>();
  const now = new Date().toISOString();

  for (const entry of entries) {
    if (!['article', 'inproceedings', 'book'].includes(entry.kind)) continue;
    const title = bibText(entry.fields.title);
    if (!title) {
      warnings.push(`${entry.key} was skipped because it has no title.`);
      continue;
    }
    const type: NodeType = entry.kind === 'book' ? 'book' : 'paper';
    const doi = bibText(entry.fields.doi);
    const id = importId(type, doi.toLowerCase() || entry.key);
    if (ids.has(id)) {
      warnings.push(`${entry.key} was skipped because it duplicates another entry.`);
      continue;
    }
    const authors = bibText(entry.fields.author).split(/\s+and\s+/i).map((name) => name.trim()).filter(Boolean);
    const parsedYear = Number(entry.fields.year);
    const year = Number.isInteger(parsedYear) && parsedYear > 0 ? parsedYear : undefined;
    const url = bibText(entry.fields.url) || (doi ? `https://doi.org/${doi}` : '');
    const fields = type === 'book'
      ? {
          ...(authors.length > 0 ? { author: authors.join(', ') } : {}),
          ...(year !== undefined ? { year } : {}),
        }
      : {
          ...(authors.length > 0 ? { authors } : {}),
          ...(year !== undefined ? { year } : {}),
          ...(bibText(entry.fields.journal ?? entry.fields.booktitle)
            ? { venue: bibText(entry.fields.journal ?? entry.fields.booktitle) }
            : {}),
          ...(doi ? { doi } : {}),
        };
    const parsed = nodeSchema.safeParse({
      id,
      type,
      title,
      areas: ['research'],
      tags: ['bibtex'],
      ...(url ? { url } : {}),
      source: `bibtex:${entry.key}`,
      fields,
      pinned: false,
      archived: false,
      createdAt: now,
      updatedAt: now,
    });
    if (!parsed.success) {
      warnings.push(`${entry.key} was skipped because its fields are malformed.`);
      continue;
    }
    ids.add(id);
    nodes.push(parsed.data);
  }
  if (entries.length === 0) warnings.push('No supported BibTeX entries were found.');
  return preview('bibtex', { nodes, edges: [], events: [], captures: [] }, existingIds, warnings);
}

interface WriteOperation {
  collection: CollectionName;
  id: string;
  data: Record<string, unknown>;
}

function cleanDocument(input: object): Record<string, unknown> {
  const output: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  delete output.id;
  delete output.degree;
  delete output.neighbourAreas;
  delete output.shares;
  delete output.readers;
  delete output.editors;
  delete output.sharedVia;
  delete output.pendingLink;
  for (const key of timestampKeys) {
    const value = output[key];
    if (typeof value === 'string') {
      const date = new Date(value);
      output[key] = Number.isFinite(date.getTime()) ? Timestamp.fromDate(date) : serverTimestamp();
    }
  }
  return output;
}

export function planImportDocuments(
  input: ImportPreview,
  strategy: ImportConflictStrategy,
): { operations: number; skipped: number } {
  const existing = new Set(input.existingIds);
  const documents = [...input.nodes, ...input.edges, ...input.events, ...input.captures];
  const skipped = strategy === 'skip' ? documents.filter((doc) => existing.has(doc.id)).length : 0;
  return { operations: documents.length - skipped, skipped };
}

function operationsFor(input: ImportPreview, strategy: ImportConflictStrategy): WriteOperation[] {
  const existing = new Set(input.existingIds);
  const groups = [
    { collection: COLLECTIONS.nodes, documents: input.nodes },
    { collection: COLLECTIONS.edges, documents: input.edges },
    { collection: COLLECTIONS.events, documents: input.events },
    { collection: COLLECTIONS.captures, documents: input.captures },
  ] as const;
  return groups.flatMap(({ collection, documents }) =>
    documents
      .filter((document) => strategy === 'merge' || !existing.has(document.id))
      .map((document) => ({ collection, id: document.id, data: cleanDocument(document) })),
  );
}

export async function applyImport(
  input: ImportPreview,
  strategy: ImportConflictStrategy,
  onProgress?: (written: number, total: number) => void,
): Promise<ImportWriteResult> {
  const operations = operationsFor(input, strategy);
  const planned = planImportDocuments(input, strategy);
  let written = 0;
  let batches = 0;
  for (let index = 0; index < operations.length; index += BATCH_LIMIT) {
    const chunk = operations.slice(index, index + BATCH_LIMIT);
    const batch = writeBatch(db());
    for (const operation of chunk) {
      batch.set(docRef(operation.collection, operation.id), operation.data, { merge: strategy === 'merge' });
    }
    await batch.commit();
    written += chunk.length;
    batches += 1;
    onProgress?.(written, operations.length);
  }
  return { written, skipped: planned.skipped, batches };
}
