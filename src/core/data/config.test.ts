import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  brainConfigSchema,
  configStorageKey,
  defaultBrainConfig,
  parseBrainConfig,
  readLocalConfig,
  templateDefaults,
} from '@/core/data/config';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Brain config', () => {
  it('provides independent safe default areas', () => {
    const first = defaultBrainConfig();
    const second = defaultBrainConfig();
    first.areas = first.areas.map((area, index) => index === 0 ? { ...area, label: 'Changed' } : area);
    expect(second.areas[0]?.label).toBe('Research');
    expect(second.areas).toHaveLength(10);
    expect(second.savedViews).toEqual([]);
    expect(second.templates).toEqual([]);
  });

  it('falls back for malformed data and ignores duplicate area ids', () => {
    expect(parseBrainConfig({ version: 1, areas: 'bad' })).toEqual(defaultBrainConfig());
    const areas = defaultBrainConfig().areas;
    const config = parseBrainConfig({
      version: 1,
      areas: [...areas, { ...areas[0], label: 'Duplicate' }],
      savedViews: [],
      templates: [],
    });
    expect(config.areas).toHaveLength(10);
    expect(config.areas[0]?.label).toBe('Research');
  });

  it('accepts custom areas, saved board views and rich templates', () => {
    const config = defaultBrainConfig();
    config.areas.push({ id: 'custom-lab', label: 'Custom Lab', builtIn: false });
    config.savedViews.push({
      id: 'view-1',
      name: 'Research board',
      query: 'agent',
      type: 'paper',
      area: 'custom-lab',
      view: 'board',
      groupBy: 'priority',
      sort: [{ columnId: 'title', dir: 'asc' }],
    });
    config.templates.push({
      id: 'template-1',
      name: 'Paper review',
      type: 'paper',
      title: 'Paper: ',
      areas: ['research'],
      tags: ['review'],
      body: '## Summary\n\n## Critique',
      status: 'to_read',
      fields: { relevance: 'high' },
    });
    expect(brainConfigSchema.safeParse(config).success).toBe(true);
    const template = config.templates[0];
    if (!template) throw new Error('Expected the template fixture to be present.');
    expect(templateDefaults(template)).toMatchObject({
      type: 'paper',
      body: '## Summary\n\n## Critique',
      status: 'to_read',
      fields: { relevance: 'high' },
    });
  });

  it('scopes the local fallback to the account and survives invalid storage JSON', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
    vi.stubGlobal('window', { localStorage: storage });
    const key = configStorageKey('user-a');
    const config = defaultBrainConfig();
    config.savedViews.push({
      id: 'v', name: 'Local', query: '', type: null, area: null,
      view: 'list', groupBy: 'status', sort: [],
    });
    storage.setItem(key, JSON.stringify(config));

    expect(readLocalConfig('user-a')?.savedViews[0]?.name).toBe('Local');
    expect(readLocalConfig('user-b')).toBeNull();
    storage.setItem(key, '{broken');
    expect(readLocalConfig('user-a')).toBeNull();
  });
});
