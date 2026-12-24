/**
 * The editor form for a node's type-specific `fields` is derived from the Zod
 * schema, not hand-written fifteen times.
 *
 * The alternative was a parallel table of form definitions — which drifts from
 * the schema the first time a field is added, and the drift is silent. Reading
 * `FIELDS_BY_TYPE` means a new field in src/lib/schema.ts appears in the editor
 * in the same commit, with the right control and the right validation.
 *
 * Two things the schema genuinely cannot tell us are declared here instead:
 * the human label for a key, and whether a string is a date, a URL or a
 * paragraph (all three are `string()` to Zod).
 */
import type { ZodType } from 'zod';

import { FIELDS_BY_TYPE } from '@/core/data/schema';
import type { NodeType } from '@/types/node';

export type ControlKind = 'text' | 'textarea' | 'number' | 'boolean' | 'enum' | 'date' | 'url' | 'tags';

export interface FieldSpec {
  key: string;
  label: string;
  control: ControlKind;
  required: boolean;
  options?: readonly string[];
  min?: number;
  max?: number;
  placeholder?: string;
}

/** Keys whose string is really a calendar date. */
const DATE_KEYS = new Set(['deadline', 'targetAt', 'lastContactAt', 'lastEditedAt']);

/** Keys whose string is really a URL. */
const URL_KEYS = new Set(['homepage', 'labUrl', 'portalUrl', 'doi', 'scholar', 'github', 'x']);

/** Keys that deserve a box rather than a line. */
const LONG_KEYS = new Set(['takeaway', 'keyInsight', 'keyIdea', 'nextAction', 'requirements']);

/**
 * Labels. A key with no entry falls back to a de-camel-cased version of itself,
 * which is right often enough (`instructor`, `platform`, `genre`) that only the
 * awkward ones are listed.
 */
const LABELS: Record<string, string> = {
  totalLectures: 'Lectures total',
  lecturesDone: 'Lectures done',
  estimateMin: 'Estimate (min)',
  totalPages: 'Pages total',
  pagesRead: 'Pages read',
  targetAt: 'Target date',
  lastContactAt: 'Last contact',
  lastEditedAt: 'Last edited',
  labUrl: 'Lab page',
  portalUrl: 'Application portal',
  sopStatus: 'SOP',
  cvStatus: 'CV',
  lorStatus: 'Letters',
  transcriptStatus: 'Transcripts',
  feePaid: 'Fee paid',
  fitScore: 'Fit (1–10)',
  acceptingStudents: 'Taking students',
  formSubmitted: 'Form submitted',
  researchArea: 'Research area',
  scholar: 'Google Scholar',
  github: 'GitHub',
  x: 'X / Twitter',
  keyInsight: 'Key insight',
  keyIdea: 'Key idea',
  reviewPeriod: 'Review period',
  actionNeeded: 'Needs action',
  promotedTo: 'Promoted to',
  lengthNote: 'Length',
  forWhom: 'For',
  blockStart: 'Starts',
  blockEnd: 'Ends',
  nextAction: 'Next action',
  recurs: 'Repeats',
};

const humanise = (key: string): string => {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
};

/* ── Zod introspection ─────────────────────────────────────────────────────
   Zod v4 exposes the parsed definition on `.def`. It is typed as a union of
   every def shape, so reading `innerType`/`entries`/`element` means narrowing
   by `type` first. These three helpers are the whole of it. */

interface AnyDef {
  type: string;
  innerType?: ZodType;
  entries?: Record<string, string | number>;
  element?: ZodType;
  shape?: Record<string, ZodType>;
  checks?: unknown[];
}

/** AnyDef is the read-only projection of Zod's per-type def union that this
 *  file needs; the widening is structural, so no cast is required. */
const defOf = (schema: ZodType): AnyDef => schema.def;

/** Peel `optional` / `nullable` / `default` wrappers off to reach the real type. */
function unwrap(schema: ZodType): { inner: ZodType; optional: boolean } {
  let inner = schema;
  let optional = false;
  for (let i = 0; i < 8; i++) {
    const d = defOf(inner);
    if ((d.type === 'optional' || d.type === 'nullable' || d.type === 'default') && d.innerType) {
      optional = true;
      inner = d.innerType;
    } else break;
  }
  return { inner, optional };
}

/** `number().min(1).max(10)` → `{ min: 1, max: 10 }`. Used for the fit score. */
function numericBounds(schema: ZodType): { min?: number; max?: number } {
  const out: { min?: number; max?: number } = {};
  for (const check of defOf(schema).checks ?? []) {
    const def = (check as { _zod?: { def?: unknown } })._zod?.def;
    if (!def || typeof def !== 'object') continue;
    const c = def as { check?: string; value?: number };
    if (c.check === 'greater_than' && typeof c.value === 'number') out.min = c.value;
    if (c.check === 'less_than' && typeof c.value === 'number') out.max = c.value;
  }
  return out;
}

function controlFor(key: string, inner: ZodType): { control: ControlKind; options?: string[] } {
  const type = defOf(inner).type;

  if (type === 'enum') {
    return { control: 'enum', options: Object.keys(defOf(inner).entries ?? {}) };
  }
  if (type === 'boolean') return { control: 'boolean' };
  if (type === 'number') return { control: 'number' };
  if (type === 'array') return { control: 'tags' };
  if (DATE_KEYS.has(key)) return { control: 'date' };
  if (URL_KEYS.has(key)) return { control: 'url' };
  if (LONG_KEYS.has(key)) return { control: 'textarea' };
  return { control: 'text' };
}

const CACHE = new Map<NodeType, FieldSpec[]>();

/** The editable `fields` of a node type, in schema declaration order. */
export function fieldSpecsFor(type: NodeType): FieldSpec[] {
  const cached = CACHE.get(type);
  if (cached) return cached;

  const shape = defOf(FIELDS_BY_TYPE[type]).shape ?? {};
  const specs: FieldSpec[] = [];

  for (const [key, schema] of Object.entries(shape)) {
    const { inner, optional } = unwrap(schema);
    const { control, options } = controlFor(key, inner);
    const bounds = control === 'number' ? numericBounds(inner) : {};
    specs.push({
      key,
      label: LABELS[key] ?? humanise(key),
      control,
      required: !optional,
      ...(options ? { options } : {}),
      ...bounds,
    });
  }

  CACHE.set(type, specs);
  return specs;
}

/**
 * Render a stored field value as one line of text — the read view, and the
 * fallback for anything the editor does not know how to draw.
 */
/** `number().min(1).max(10)` fields render as `n/10` — the fit-score UI convention. */
function formatNumber(value: number, spec?: FieldSpec): string {
  return spec?.max === 10 && spec.min === 1 ? `${String(value)}/10` : String(value);
}

export function formatFieldValue(value: unknown, spec?: FieldSpec): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.length ? value.map(String).join(', ') : '—';
  if (typeof value === 'number') return formatNumber(value, spec);
  if (typeof value === 'string') return value.replace(/_/g, ' ');
  return JSON.stringify(value);
}
