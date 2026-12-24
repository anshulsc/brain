/**
 * Full-database JSON export.
 *
 * Built in Phase 1 deliberately, before there was anything to lose.
 * Anything that deletes or overwrites in bulk calls exportAll() first and
 * refuses to proceed if it throws — including the Phase 3 migration.
 *
 * The output is the re-import format: same shape as data/extracted.json, so a
 * restore path exists from day one rather than being invented after an
 * accident.
 */
import { getDocs, type Timestamp } from 'firebase/firestore';

import { col, COLLECTIONS, type CollectionName } from '@/core/data/firestore';
import { log } from '@/core/utils/log';

export interface ExportBundle {
  meta: {
    exportedAt: string;
    schemaVersion: number;
    app: string;
    counts: Record<string, number>;
  };
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
  events: Record<string, unknown>[];
  captures: Record<string, unknown>[];
  /** The dumped `meta` COLLECTION (meta/config, DATAMODEL.md §8) — specified
   *  but currently unwritten, so usually []. Named `metaCollection` because
   *  the bundle's own bookkeeping already owns the `meta` key, and renaming
   *  that would break the re-import shape. Dumped even when empty: a "full"
   *  export must not silently skip a collection that has nothing in it yet. */
  metaCollection: Record<string, unknown>[];
}

/** Firestore Timestamps do not survive JSON.stringify as anything useful, so
 *  they are flattened to ISO strings, which re-import cleanly. */
function serialise(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'object') {
    if ('toDate' in value && typeof (value as Timestamp).toDate === 'function') {
      return (value as Timestamp).toDate().toISOString();
    }
    if (Array.isArray(value)) return value.map(serialise);
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, serialise(v)]),
    );
  }
  return value;
}

async function dump(name: CollectionName): Promise<Record<string, unknown>[]> {
  // getDocs, not the listener cache: an export must be a complete snapshot,
  // including anything no open view happens to be subscribed to.
  const snap = await getDocs(col(name));
  return snap.docs.map((d) => ({ id: d.id, ...(serialise(d.data()) as object) }));
}

export async function exportAll(): Promise<ExportBundle> {
  const [nodes, edges, events, captures, metaDocs] = await Promise.all([
    dump(COLLECTIONS.nodes),
    dump(COLLECTIONS.edges),
    dump(COLLECTIONS.events),
    dump(COLLECTIONS.captures),
    dump(COLLECTIONS.meta),
  ]);

  return {
    meta: {
      exportedAt: new Date().toISOString(),
      schemaVersion: 1,
      app: 'brain',
      counts: {
        nodes: nodes.length,
        edges: edges.length,
        events: events.length,
        captures: captures.length,
        meta: metaDocs.length,
      },
    },
    nodes,
    edges,
    events,
    captures,
    metaCollection: metaDocs,
  };
}

/** Triggers a download. Returns the filename so a caller can report it. */
export async function downloadExport(): Promise<string> {
  const bundle = await exportAll();
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const filename = `brain-${stamp}.json`;

  const url = URL.createObjectURL(
    new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);

  log.info('exported', bundle.meta.counts);
  return filename;
}
