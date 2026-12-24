interface RetainedRunDetail {
  run: { id: string; updatedAt: number };
}

export function retainRunDetails<T extends RetainedRunDetail>(
  details: Record<string, T>,
  openRunIds: ReadonlySet<string>,
  recentLimit = 16,
): Record<string, T> {
  const recent = Object.values(details)
    .filter((detail) => !openRunIds.has(detail.run.id))
    .sort((a, b) => b.run.updatedAt - a.run.updatedAt)
    .slice(0, recentLimit);
  const retainedIds = new Set([...openRunIds, ...recent.map((detail) => detail.run.id)]);
  if (Object.keys(details).length === retainedIds.size) return details;
  return Object.fromEntries(Object.entries(details).filter(([id]) => retainedIds.has(id)));
}
