import { useCallback, useEffect, useState } from 'react';
import { getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  array,
  boolean,
  enum as zenum,
  literal,
  nullable,
  object,
  record,
  string,
  unknown,
  type infer as Infer,
} from 'zod';

import { auth } from '@/core/data/firebase';
import { COLLECTIONS, docRef } from '@/core/data/firestore';
import { AREA_LABEL } from '@/core/domain/areas';
import { log } from '@/core/utils/log';
import { AREA_IDS, NODE_TYPES } from '@/types/node';

const areaId = zenum(AREA_IDS);
const nodeType = zenum(NODE_TYPES);

export const areaConfigSchema = object({
  id: string().regex(/^[a-z][a-z0-9-]{1,39}$/),
  label: string().trim().min(1).max(60),
  builtIn: boolean(),
});

export const savedViewSchema = object({
  id: string().min(1).max(80),
  name: string().trim().min(1).max(80),
  query: string().max(500),
  type: nullable(nodeType),
  area: nullable(string()),
  view: zenum(['grid', 'list', 'board']),
  groupBy: zenum(['status', 'area', 'priority']),
  sort: array(object({ columnId: string().min(1), dir: zenum(['asc', 'desc']) })).max(4),
});

export const nodeTemplateSchema = object({
  id: string().min(1).max(80),
  name: string().trim().min(1).max(80),
  type: nodeType,
  title: string().max(500),
  areas: array(areaId).min(1),
  tags: array(string().max(80)).max(50),
  summary: string().max(1000).optional(),
  body: string().max(100_000).optional(),
  status: string().max(80).optional(),
  url: string().max(4000).optional(),
  fields: record(string(), unknown()),
});

export const brainConfigSchema = object({
  version: literal(1),
  areas: array(areaConfigSchema).max(100),
  savedViews: array(savedViewSchema).max(100),
  templates: array(nodeTemplateSchema).max(100),
});

export type AreaConfig = Infer<typeof areaConfigSchema>;
export type SavedView = Infer<typeof savedViewSchema>;
export type LibraryView = SavedView['view'];
export type BoardGroup = SavedView['groupBy'];
export type NodeTemplate = Infer<typeof nodeTemplateSchema>;
export type BrainConfig = Infer<typeof brainConfigSchema>;
export type ConfigStorage = 'cloud' | 'local';

export function defaultBrainConfig(): BrainConfig {
  return {
    version: 1,
    areas: AREA_IDS.map((id) => ({ id, label: AREA_LABEL[id], builtIn: true })),
    savedViews: [],
    templates: [],
  };
}

function uniqueAreas(areas: readonly AreaConfig[]): AreaConfig[] {
  const seen = new Set<string>();
  return areas.filter((area) => {
    if (seen.has(area.id)) return false;
    seen.add(area.id);
    return true;
  });
}

export function parseBrainConfig(input: unknown): BrainConfig {
  const parsed = brainConfigSchema.safeParse(input);
  if (!parsed.success) return defaultBrainConfig();
  return {
    ...parsed.data,
    areas: parsed.data.areas.length > 0 ? uniqueAreas(parsed.data.areas) : defaultBrainConfig().areas,
  };
}

export function configStorageKey(uid: string): string {
  return `brain:${uid}:library-config:v1`;
}

export function readLocalConfig(uid: string): BrainConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(configStorageKey(uid));
    return raw === null ? null : parseBrainConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeLocalConfig(uid: string, config: BrainConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(configStorageKey(uid), JSON.stringify(config));
  } catch {
    // A full or disabled local store must not block the cloud write.
  }
}

export async function readBrainConfig(uid: string): Promise<{ config: BrainConfig; storage: ConfigStorage }> {
  const local = readLocalConfig(uid);
  try {
    const snap = await getDoc(docRef(COLLECTIONS.meta, 'config'));
    if (!snap.exists()) return { config: local ?? defaultBrainConfig(), storage: 'local' };
    const parsed = brainConfigSchema.safeParse(snap.data());
    if (!parsed.success) {
      log.warn('ignored invalid meta/config', { issues: parsed.error.issues });
      return { config: local ?? defaultBrainConfig(), storage: 'local' };
    }
    const config = parseBrainConfig(parsed.data);
    writeLocalConfig(uid, config);
    return { config, storage: 'cloud' };
  } catch {
    return { config: local ?? defaultBrainConfig(), storage: 'local' };
  }
}

export async function writeBrainConfig(uid: string, config: BrainConfig): Promise<ConfigStorage> {
  const clean = parseBrainConfig(config);
  writeLocalConfig(uid, clean);
  try {
    await setDoc(docRef(COLLECTIONS.meta, 'config'), { ...clean, updatedAt: serverTimestamp() });
    return 'cloud';
  } catch (error) {
    log.warn('meta/config unavailable; using local fallback', { error });
    return 'local';
  }
}

export function newConfigId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

const CONFIG_EVENT = 'brain:library-config';

export function useBrainConfig() {
  const uid = auth().currentUser?.uid ?? 'signed-out';
  const [state, setState] = useState<{
    config: BrainConfig;
    storage: ConfigStorage;
    hydrated: boolean;
  }>({ config: defaultBrainConfig(), storage: 'local', hydrated: false });

  useEffect(() => {
    let active = true;
    void readBrainConfig(uid).then((next) => {
      if (active) setState({ ...next, hydrated: true });
    });
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ uid: string; config: BrainConfig }>).detail;
      if (detail.uid === uid) {
        setState((current) => ({ ...current, config: detail.config }));
      }
    };
    window.addEventListener(CONFIG_EVENT, sync);
    return () => {
      active = false;
      window.removeEventListener(CONFIG_EVENT, sync);
    };
  }, [uid]);

  const save = useCallback(
    async (config: BrainConfig): Promise<ConfigStorage> => {
      const clean = parseBrainConfig(config);
      setState((current) => ({ ...current, config: clean, hydrated: true }));
      const storage = await writeBrainConfig(uid, clean);
      setState((current) => ({ ...current, storage }));
      window.dispatchEvent(new CustomEvent(CONFIG_EVENT, { detail: { uid, config: clean } }));
      return storage;
    },
    [uid],
  );

  return { ...state, save };
}

export function isBuiltInArea(config: BrainConfig, id: string): boolean {
  return config.areas.some((area) => area.id === id && area.builtIn);
}

export function areaLabel(config: BrainConfig, id: string): string {
  return config.areas.find((area) => area.id === id)?.label ?? id.replace(/[-_]/g, ' ');
}

export function templateDefaults(template: NodeTemplate): {
  type: NodeTemplate['type'];
  title: string;
  areas: NodeTemplate['areas'];
  tags: string[];
  summary?: string;
  body?: string;
  status?: string;
  url?: string;
  fields: Record<string, unknown>;
} {
  return {
    type: template.type,
    title: template.title,
    areas: [...template.areas],
    tags: [...template.tags],
    ...(template.summary !== undefined ? { summary: template.summary } : {}),
    ...(template.body !== undefined ? { body: template.body } : {}),
    ...(template.status !== undefined ? { status: template.status } : {}),
    ...(template.url !== undefined ? { url: template.url } : {}),
    fields: { ...template.fields },
  };
}

export const CONFIG_LIMITS = {
  maxAreas: 100,
  maxSavedViews: 100,
  maxTemplates: 100,
  maxSortColumns: 4,
} as const;
