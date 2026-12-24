import type { Timestamp } from 'firebase/firestore';

/** DATAMODEL.md §2. Order is the display order in filters and the rail. */
export const AREA_IDS = [
  'research',
  'learning',
  'career',
  'health',
  'money',
  'craft',
  'culture',
  'admin',
  'self',
  'people',
] as const;
export type AreaId = (typeof AREA_IDS)[number];

/** DATAMODEL.md §3. */
export const NODE_TYPES = [
  'course',
  'task',
  'habit',
  'idea',
  'book',
  'watch',
  'project',
  'note',
  'person',
  'application',
  'paper',
  'document',
  'link',
  'ritual',
  'area',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export type Priority = 'low' | 'medium' | 'high';
/** What someone else may do with a shared node (ADR 0007). */
export type ShareRole = 'view' | 'edit';
export type Rating = 1 | 2 | 3 | 4 | 5;

export interface BrainNode {
  id: string;
  type: NodeType;
  title: string;
  summary?: string;
  body?: string;
  areas: AreaId[];
  tags: string[];
  status?: string;
  priority?: Priority;
  rating?: Rating;
  progress?: number;
  url?: string;
  source?: string;
  startedAt?: Timestamp;
  dueAt?: Timestamp;
  completedAt?: Timestamp;
  fields: Record<string, unknown>;
  pinned: boolean;
  archived: boolean;
  /** Denormalised for the graph; recomputed client-side on edge write. §4. */
  degree?: number;
  neighbourAreas?: AreaId[];
  /** Sharing (ADR 0007). `shares` is what the node's owner chose, by uid. The
   *  rest is derived from it by lib/sharing.ts and is what firestore.rules read. */
  shares?: Record<string, ShareRole>;
  readers?: string[];
  editors?: string[];
  /** One shared project this node is directly linked and visible through. */
  sharedVia?: string;
  /** Set by a collaborator who added a note to someone's project; the owner's
   *  client turns it into the edge and clears it. */
  pendingLink?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Status vocabularies per type. DATAMODEL.md §5, plus the corrections in
 *  memory/reports/gap-analysis.md §C8 (document loses `preparing`, book uses `finished`). */
export const STATUS_BY_TYPE = {
  course: ['should_do', 'not_started', 'doing', 'paused', 'completed', 'dropped'],
  task: ['todo', 'doing', 'blocked', 'done', 'dropped'],
  idea: ['raw', 'explore', 'researching', 'doing', 'someday', 'killed'],
  book: ['to_read', 'reading', 'paused', 'finished', 'abandoned'],
  watch: ['to_watch', 'watching', 'watched', 'dropped'],
  project: ['idea', 'planning', 'active', 'on_hold', 'shipped', 'dead'],
  application: ['not_started', 'preparing', 'submitted', 'decided'],
  paper: ['to_read', 'reading', 'read', 'skimmed'],
  document: ['not_started', 'drafting', 'review', 'done', 'requested', 'received'],
  link: ['saved', 'consumed', 'revisiting'],
  habit: [],
  note: [],
  person: [],
  ritual: [],
  area: [],
} as const satisfies Record<NodeType, readonly string[]>;
