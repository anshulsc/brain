import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import {
  Archive,
  Columns3,
  Download,
  LayoutGrid,
  Plus,
  Rows3,
  Search,
  Settings2,
  Upload,
  X,
} from 'lucide-react';

import { useNodes } from '@/core/data/queries';
import { useUpdateNode } from '@/core/data/mutations';
import { newConfigId, useBrainConfig, type BoardGroup, type LibraryView, type SavedView } from '@/core/data/config';
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { Input, Select } from '@/components/ui/Field';
import { ToggleChip } from '@/components/ui/Chip';
import { Button, IconButton } from '@/components/ui/Button';
import { NodeRow } from '@/features/nodes/NodeRow';
import { NodeCards, NodeGrid, type Sort } from '@/features/table/NodeGrid';
import { BulkBar } from '@/features/table/BulkBar';
import SavedViewsBar from '@/features/table/SavedViewsBar';
import { cellText, columnsFor, type GridColumn } from '@/features/table/columns';
import { downloadCsv, toCsv } from '@/core/utils/csv';
import { TYPE_META, TYPE_ORDER } from '@/core/domain/nodeMeta';
import { openNewNode } from '@/core/state/ui';
import { toastError } from '@/core/state/toast';
import { asText, sortKey } from '@/core/utils/text';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { AREA_IDS, type BrainNode, type NodeType } from '@/types/node';

const KanbanBoard = lazy(() => import('@/features/table/KanbanBoard'));
const ArchiveDrawer = lazy(() => import('@/features/table/ArchiveDrawer'));
const ImportDialog = lazy(() => import('@/features/settings/ImportDialog'));
const ConfigDialog = lazy(() => import('@/features/settings/ConfigDialog'));

/** Grid, List and the lazy Board share one filtered and sorted array. */
export default function Library() {
  const nodes = useNodes();
  const update = useUpdateNode();
  const desktop = useIsDesktop();
  const brainConfig = useBrainConfig();
  const config = brainConfig.config;

  const [q, setQ] = useState('');
  const [type, setType] = useState<NodeType | null>(null);
  const [area, setArea] = useState<string | null>(null);
  const [view, setView] = useState<LibraryView>('grid');
  const [groupBy, setGroupBy] = useState<BoardGroup>('status');
  const [sort, setSort] = useState<Sort[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);

  const counts = useMemo(() => {
    const byType = new Map<NodeType, number>();
    const byArea = new Map<string, number>();
    for (const n of nodes.data) {
      byType.set(n.type, (byType.get(n.type) ?? 0) + 1);
      for (const a of n.areas) byArea.set(a, (byArea.get(a) ?? 0) + 1);
    }
    return { byType, byArea };
  }, [nodes.data]);

  const columns = useMemo(() => columnsFor(type), [type]);
  const areaLabels = useMemo(
    () => Object.fromEntries(config.areas.map((item) => [item.id, item.label])),
    [config.areas],
  );

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return nodes.data.filter((n) => {
      if (type && n.type !== type) return false;
      if (area && !(n.areas as readonly string[]).includes(area)) return false;
      if (!needle) return true;
      return (
        n.title.toLowerCase().includes(needle) ||
        (n.summary?.toLowerCase().includes(needle) ?? false) ||
        n.tags.some((t) => t.includes(needle))
      );
    });
  }, [nodes.data, q, type, area]);

  const sorted = useMemo(() => {
    if (sort.length === 0) return filtered;
    const byId = new Map(columns.map((c) => [c.id, c]));
    return [...filtered].sort((a, b) => {
      for (const { columnId, dir } of sort) {
        const column = byId.get(columnId);
        if (!column) continue;
        const cmp = compare(column.read(a), column.read(b)) * (dir === 'asc' ? 1 : -1);
        if (cmp !== 0) return cmp;
      }
      return 0;
    });
  }, [filtered, sort, columns]);

  const grouped = useMemo(() => {
    const map = new Map<NodeType, BrainNode[]>();
    for (const n of sorted) {
      const list = map.get(n.type) ?? [];
      list.push(n);
      map.set(n.type, list);
    }
    return TYPE_ORDER.filter((t) => map.has(t)).map((t) => [t, map.get(t) ?? []] as const);
  }, [sorted]);

  const selection = useMemo(() => sorted.filter((n) => selected.has(n.id)), [sorted, selected]);

  /** One cell, one field, one write. */
  const commit = useCallback(
    (node: BrainNode, column: GridColumn, value: unknown) => {
      const result = column.write?.(node, value);
      if (!result?.patch) return;
      if (result.field) {
        // Type-specific fields are merged and written as one `fields` value.
        const key = result.field;
        const merged = { ...node.fields, ...result.patch };
        const fields =
          value === '' || value === undefined
            ? Object.fromEntries(Object.entries(merged).filter(([k]) => k !== key))
            : merged;
        update.mutate(
          { id: node.id, type: node.type, patch: { fields } },
          { onError: () => { toastError(`Could not save ${column.header}`); } },
        );
        return;
      }

      // Empty common fields are deleted rather than stored as blank strings.
      const entry = Object.entries(result.patch)[0];
      if (!entry) return;
      const [key, next] = entry;
      const empty = next === '' || next === undefined;
      const dates = key === 'dueAt' && !empty ? { dueAt: new Date(`${asText(next)}T00:00:00`) } : undefined;
      update.mutate(
        {
          id: node.id,
          type: node.type,
          patch: empty || dates ? {} : { [key]: next },
          ...(dates ? { dates } : {}),
          ...(empty ? { clear: [key as keyof BrainNode] } : {}),
        },
        { onError: () => { toastError(`Could not save ${column.header}`); } },
      );
    },
    [update],
  );

  const exportCsv = () => {
    const csv = toCsv(
      sorted,
      columns.map((c) => ({ header: c.header, value: (n: BrainNode) => cellText(c, n) })),
    );
    downloadCsv(`brain-${type ?? 'everything'}-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  };

  const applyView = (saved: SavedView) => {
    setQ(saved.query);
    setType(saved.type);
    setArea(saved.area);
    setView(saved.view);
    setGroupBy(saved.groupBy);
    setSort(saved.sort);
    setSelected(new Set());
  };

  const saveView = async (name: string): Promise<void> => {
    const existing = config.savedViews.find((saved) => saved.name.toLowerCase() === name.toLowerCase());
    if (!existing && config.savedViews.length >= 100) throw new Error('Saved view limit reached.');
    const saved: SavedView = {
      id: existing?.id ?? newConfigId('view'),
      name,
      query: q,
      type,
      area,
      view,
      groupBy,
      sort,
    };
    await brainConfig.save({
      ...config,
      savedViews: [...config.savedViews.filter((item) => item.id !== saved.id), saved],
    });
  };

  const deleteView = async (id: string): Promise<void> => {
    await brainConfig.save({ ...config, savedViews: config.savedViews.filter((item) => item.id !== id) });
  };

  const activeFilters = Boolean(q || type || area);

  if (nodes.error) {
    return <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10"><ErrorState message={nodes.error.message} /></div>;
  }

  return (
    <div className="mx-auto max-w-(--content-max) px-6 md:px-10 py-10 md:py-14 flex flex-col">
      <header className="flex flex-col gap-5 mb-6 animate-rise">
        <div className="flex items-end justify-between gap-6 flex-wrap">
          <h1 className="font-display text-2xl leading-none">{type ? TYPE_META[type].plural : 'Everything'}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => { openNewNode(); }}><Plus size={12} /> New</Button>
            <Button size="sm" variant="ghost" onClick={() => { setImportOpen(true); }}><Upload size={12} /> Import</Button>
            <Button size="sm" variant="ghost" onClick={() => { setConfigOpen(true); }}><Settings2 size={12} /> Customize</Button>
            <Button size="sm" variant="ghost" onClick={exportCsv} disabled={sorted.length === 0}><Download size={12} /> CSV</Button>
            <p className="px-1 text-xs text-ink-faint tnum">
              {sorted.length === nodes.data.length ? String(nodes.data.length) : `${String(sorted.length)} of ${String(nodes.data.length)}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative max-w-sm grow">
            <Search size={14} aria-hidden className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint pointer-events-none" />
            <Input value={q} onChange={(e) => { setQ(e.target.value); }} placeholder="Filter by title, summary or tag" aria-label="Filter" className="pl-8" />
          </div>
          <div className="glide relative flex items-center gap-1" role="group" aria-label="View">
            <IconButton label="Grid" size="sm" aria-pressed={view === 'grid'} className={view === 'grid' ? 'text-ink-hi bg-raised' : ''} onClick={() => { setView('grid'); }}><LayoutGrid size={13} /></IconButton>
            <IconButton label="List" size="sm" aria-pressed={view === 'list'} className={view === 'list' ? 'text-ink-hi bg-raised' : ''} onClick={() => { setView('list'); }}><Rows3 size={13} /></IconButton>
            <IconButton label="Board" size="sm" aria-pressed={view === 'board'} className={view === 'board' ? 'text-ink-hi bg-raised' : ''} onClick={() => { setView('board'); }}><Columns3 size={13} /></IconButton>
          </div>
          {view === 'board' && (
            <div className="w-32"><Select aria-label="Group board by" options={['status', 'area', 'priority']} value={groupBy} onChange={(event) => { setGroupBy(event.target.value as BoardGroup); }} /></div>
          )}
          <Button size="sm" variant={archiveOpen ? 'accent' : 'ghost'} onClick={() => { setArchiveOpen(true); }}><Archive size={12} /> Archived</Button>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {TYPE_ORDER.filter((t) => counts.byType.has(t)).map((t) => (
              <ToggleChip key={t} on={type === t} icon={TYPE_META[t].icon} count={counts.byType.get(t) ?? 0} onClick={() => { setType(type === t ? null : t); setSort([]); setSelected(new Set()); }}>
                {TYPE_META[t].plural}
              </ToggleChip>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {config.areas.filter((item) => counts.byArea.has(item.id)).map((item) => {
              const builtIn = (AREA_IDS as readonly string[]).includes(item.id) ? item.id as BrainNode['areas'][number] : undefined;
              return (
                <ToggleChip key={item.id} on={area === item.id} {...(builtIn ? { dot: builtIn } : {})} count={counts.byArea.get(item.id) ?? 0} onClick={() => { setArea(area === item.id ? null : item.id); }}>
                  {item.label}
                </ToggleChip>
              );
            })}
            {activeFilters && (
              <IconButton label="Clear filters" size="sm" onClick={() => { setQ(''); setType(null); setArea(null); }}><X size={13} /></IconButton>
            )}
          </div>
        </div>

        <SavedViewsBar views={config.savedViews} onApply={applyView} onSave={saveView} onDelete={deleteView} />
        {!brainConfig.hydrated && <span className="text-2xs text-ink-faint">Loading saved views…</span>}
        {brainConfig.hydrated && brainConfig.storage === 'local' && <span className="text-2xs text-ink-faint">Views are saved on this device while cloud config is unavailable.</span>}
        {view === 'grid' && desktop && sorted.length > 0 && (
          <p className="text-2xs text-ink-faint">Arrows move · Enter edits · Esc cancels · Tab commits and moves right · Space selects · shift-click a header for a second sort</p>
        )}
      </header>

      {!nodes.hydrated ? (
        <SkeletonRows rows={12} />
      ) : sorted.length === 0 ? (
        <Empty icon={<Search strokeWidth={1.5} />} title={activeFilters ? 'Nothing matches that.' : 'Nothing here yet.'} action={<Button size="sm" variant="ghost" onClick={() => { openNewNode(); }}>Make one</Button>} />
      ) : view === 'board' ? (
        <Suspense fallback={<SkeletonRows rows={8} />}><KanbanBoard rows={sorted} groupBy={groupBy} areaLabels={areaLabels} /></Suspense>
      ) : !desktop ? (
        <NodeCards rows={sorted} columns={columns} />
      ) : view === 'grid' ? (
        <NodeGrid rows={sorted} columns={columns} sort={sort} onSort={setSort} selected={selected} onSelect={setSelected} onCommit={commit} />
      ) : (
        <div className="flex flex-col gap-10">
          {grouped.map(([t, list]) => (
            <section key={t} className="flex flex-col gap-2">
              <h2 className="flex items-baseline gap-2 text-2xs uppercase tracking-[0.14em] text-ink-lo border-b border-hair pb-2">
                {TYPE_META[t].plural}<span className="tnum font-mono text-ink-faint">{list.length}</span>
              </h2>
              <ul className="flex flex-col">{list.map((n) => <NodeRow key={n.id} node={n} />)}</ul>
            </section>
          ))}
        </div>
      )}

      <BulkBar selection={selection} type={type} onClear={() => { setSelected(new Set()); }} />
      {archiveOpen && <Suspense fallback={null}><ArchiveDrawer onClose={() => { setArchiveOpen(false); }} /></Suspense>}
      {importOpen && <Suspense fallback={null}><ImportDialog onClose={() => { setImportOpen(false); }} /></Suspense>}
      {configOpen && <Suspense fallback={null}><ConfigDialog onClose={() => { setConfigOpen(false); }} /></Suspense>}
    </div>
  );
}

/** Blanks sort last in both directions: an empty cell is missing, not smallest. */
function compare(a: unknown, b: unknown): number {
  const aEmpty = a === null || a === undefined || a === '' || (Array.isArray(a) && a.length === 0);
  const bEmpty = b === null || b === undefined || b === '' || (Array.isArray(b) && b.length === 0);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  const ka = sortKey(a);
  const kb = sortKey(b);
  if (ka === null || kb === null) return 0;
  if (typeof ka === 'number' && typeof kb === 'number') return ka - kb;
  return String(ka).localeCompare(String(kb), undefined, { numeric: true, sensitivity: 'base' });
}
