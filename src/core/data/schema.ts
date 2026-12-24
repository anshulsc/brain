/**
 * Zod schemas. Every document is validated on read; malformed docs are logged
 * and skipped, never allowed to crash a view (CLAUDE.md §Data).
 *
 * Import discipline: named imports only. `import { z } from 'zod'` pulls the
 * whole namespace and costs ~20 kB gzipped extra — see ADR 0001 §7. The
 * no-restricted-imports rule in eslint.config.js enforces this.
 */
import {
  array,
  boolean,
  looseObject,
  number,
  object,
  record,
  string,
  unknown,
  union,
  literal,
  enum as zenum,
  type infer as Infer,
} from 'zod';

import { AREA_IDS, NODE_TYPES } from '@/types/node';
import { EDGE_RELS } from '@/types/edge';
import { EVENT_KINDS } from '@/types/event';

/** Firestore Timestamps arrive as class instances, not plain objects, and a
 *  pending serverTimestamp() reads back as null on the local echo. Both are
 *  accepted; the query layer converts to Date. */
const timestamp = unknown();

const areaId = zenum(AREA_IDS);
const isoDate = string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const nodeSchema = object({
  id: string().min(1),
  type: zenum(NODE_TYPES),
  title: string().min(1).max(500),
  summary: string().max(1000).optional(),
  body: string().optional(),
  areas: array(areaId).min(1),
  tags: array(string()),
  status: string().optional(),
  priority: zenum(['low', 'medium', 'high']).optional(),
  rating: union([literal(1), literal(2), literal(3), literal(4), literal(5)]).optional(),
  progress: number().min(0).max(1).optional(),
  url: string().optional(),
  source: string().optional(),
  startedAt: timestamp.optional(),
  dueAt: timestamp.optional(),
  completedAt: timestamp.optional(),
  // `fields` is a per-type escape hatch, not a dumping ground: it is stripped
  // to the type's own schema on write (see fieldsSchemaFor).
  fields: record(string(), unknown()),
  pinned: boolean(),
  archived: boolean(),
  degree: number().optional(),
  neighbourAreas: array(areaId).optional(),
  shares: record(string(), zenum(['view', 'edit'])).optional(),
  readers: array(string()).optional(),
  editors: array(string()).optional(),
  sharedVia: string().optional(),
  pendingLink: string().optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const edgeSchema = object({
  id: string().min(1),
  from: string().min(1),
  to: string().min(1),
  rel: zenum(EDGE_RELS),
  weight: number(),
  confidence: zenum(['explicit', 'inferred']),
  note: string().optional(),
  createdAt: timestamp,
});

export const eventSchema = object({
  id: string().min(1),
  kind: zenum(EVENT_KINDS),
  date: isoDate,
  at: timestamp,
  nodeId: string().optional(),
  areas: array(areaId),
  value: number().optional(),
  unit: string().optional(),
  meta: record(string(), unknown()),
  note: string().optional(),
  createdAt: timestamp,
});

export const cloudNotebookSchema = object({
  id: string().min(1),
  name: string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  content: string().min(1).max(20_000),
  readers: array(string()),
  editors: array(string()),
  revision: number().int().positive(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const memberSchema = object({
  /** The account's uid. */
  id: string().min(1),
  username: string().min(1),
  active: boolean(),
  createdAt: timestamp,
});

export const captureSchema = object({
  id: string().min(1),
  text: string(),
  guessedType: zenum(NODE_TYPES).optional(),
  guessedAreas: array(areaId).optional(),
  url: string().optional(),
  triaged: boolean(),
  promotedToNodeId: string().optional(),
  createdAt: timestamp,
});

/* ── Type-specific `fields` (DATAMODEL.md §5) ─────────────────────────────
   looseObject rather than object: a field added by a newer build must not make
   an older tab drop the document. Unknown keys survive a read and are stripped
   only on write. */

const energy = zenum(['low', 'medium', 'high', 'any']);
const lowMedHigh = zenum(['low', 'medium', 'high']);

const recallFields = {
  sr: object({
    reps: number().int().nonnegative(),
    intervalDays: number().int().positive().max(3650),
    easeFactor: number().min(1.3),
    lapses: number().int().nonnegative(),
    lastReviewedAt: isoDate.optional(),
    nextReviewAt: isoDate,
  }).optional(),
};

export const FIELDS_BY_TYPE = {
  course: looseObject({
    instructor: string().optional(),
    platform: string().optional(),
    subject: string().optional(),
    totalLectures: number().optional(),
    lecturesDone: number().optional(),
  }),
  task: looseObject({
    estimateMin: number().optional(),
    energy: energy.optional(),
    context: string().optional(),
    // gap-analysis §A1 — the Weekly Plan's PhD-prep goals land here
    target: string().optional(),
    recurs: zenum(['weekly']).optional(),
  }),
  habit: looseObject({
    cadence: zenum(['daily', 'weekdays', 'weekly', 'custom']),
    target: number().optional(),
    unit: string().optional(),
  }),
  idea: looseObject({
    ...recallFields,
    effort: lowMedHigh.optional(),
    potential: lowMedHigh.optional(),
  }),
  book: looseObject({
    ...recallFields,
    author: string().optional(),
    genre: string().optional(),
    totalPages: number().optional(),
    pagesRead: number().optional(),
    takeaway: string().optional(),
  }),
  watch: looseObject({
    kind: zenum(['movie', 'show', 'doc']).optional(),
    genre: string().optional(),
    platform: string().optional(),
    year: number().optional(),
  }),
  project: looseObject({
    kind: zenum(['coding', 'writing', 'learning', 'other']).optional(),
    nextAction: string().optional(),
    targetAt: isoDate.optional(),
  }),
  note: looseObject({
    ...recallFields,
    actionNeeded: boolean().optional(),
    promotedTo: string().optional(),
    // gap-analysis §A2 — the monthly reflection needed a home
    reviewPeriod: string().optional(),
  }),
  person: looseObject({
    institution: string().optional(),
    researchArea: string().optional(),
    lab: string().optional(),
    // Title held, not the relationship to me — "Principal Investigator",
    // "Research Group Leader". Distinguishes a PI from a postdoc at a glance.
    role: string().optional(),
    homepage: string().optional(),
    labUrl: string().optional(),
    // The three profiles that actually get checked before reaching out.
    scholar: string().optional(),
    github: string().optional(),
    x: string().optional(),
    email: string().optional(),
    formSubmitted: boolean().optional(),
    lastContactAt: isoDate.optional(),
    replied: boolean().optional(),
    acceptingStudents: boolean().optional(),
    fitScore: number().min(1).max(10).optional(),
    nextAction: string().optional(),
    // gap-analysis §A5 — both carried on the professor, neither in DATAMODEL.md
    deadline: isoDate.optional(),
    requirements: array(string()).optional(),
  }),
  application: looseObject({
    university: string(),
    program: string().optional(),
    deadline: isoDate.optional(),
    portalUrl: string().optional(),
    sopStatus: string().optional(),
    cvStatus: string().optional(),
    lorStatus: string().optional(),
    transcriptStatus: string().optional(),
    feePaid: boolean().optional(),
    outcome: zenum(['pending', 'interview', 'offer', 'reject', 'withdrawn']).optional(),
  }),
  paper: looseObject({
    ...recallFields,
    authors: array(string()).optional(),
    year: number().optional(),
    venue: string().optional(),
    topic: string().optional(),
    doi: string().optional(),
    relevance: lowMedHigh.optional(),
    keyInsight: string().optional(),
  }),
  document: looseObject({
    forWhom: string().optional(),
    version: string().optional(),
    lengthNote: string().optional(),
    reviewer: string().optional(),
    lastEditedAt: isoDate.optional(),
  }),
  link: looseObject({
    // gap-analysis §A6 — `channel` and `paper` both appear in the data
    kind: zenum(['video', 'article', 'podcast', 'thread', 'repo', 'channel', 'other']).optional(),
    platform: string().optional(),
    keyIdea: string().optional(),
  }),
  ritual: looseObject({
    day: number().min(0).max(6),
    slot: string(),
    blockStart: string().optional(),
    blockEnd: string().optional(),
  }),
  area: looseObject({}),
} as const;

export type NodeDoc = Infer<typeof nodeSchema>;
export type EdgeDoc = Infer<typeof edgeSchema>;
export type EventDoc = Infer<typeof eventSchema>;
export type CaptureDoc = Infer<typeof captureSchema>;
