import type { Timestamp } from 'firebase/firestore';

/** DATAMODEL.md §4. */
export const EDGE_RELS = [
  'relates_to', // symmetric, the default
  'part_of', // task → project, lecture → course
  'authored_by', // paper → person
  'advises', // person → application
  'cites', // paper → paper
  'sparked', // link/book → idea
  'blocks', // task → task
  'requires', // application → document
  'about', // note → anything
] as const;
export type EdgeRel = (typeof EDGE_RELS)[number];

/** Relations that read the same in both directions. Rendered both ways at read
 *  time; the mirror document is never written. DATAMODEL.md §4. */
export const SYMMETRIC_RELS: ReadonlySet<EdgeRel> = new Set<EdgeRel>(['relates_to', 'cites']);

export interface Edge {
  /** `${from}__${rel}__${to}` — the natural dedupe key. */
  id: string;
  from: string;
  to: string;
  rel: EdgeRel;
  weight: number;
  confidence: 'explicit' | 'inferred';
  note?: string;
  createdAt: Timestamp;
}

export const edgeId = (from: string, rel: EdgeRel, to: string): string =>
  `${from}__${rel}__${to}`;

export const EDGE_LABELS: Record<EdgeRel, string> = {
  relates_to: 'relates to',
  part_of: 'part of',
  authored_by: 'authored by',
  advises: 'advises',
  cites: 'cites',
  sparked: 'sparked',
  blocks: 'blocks',
  requires: 'requires',
  about: 'about',
};
