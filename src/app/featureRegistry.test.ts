import { describe, expect, it } from 'vitest';

import {
  buildGoToKeymap,
  FEATURE_ROUTES,
  mobileFeatureRoutes,
  railFeatureRoutes,
} from './featureRegistry';
import {
  listRegisteredAssistantTools,
  registerAssistantTool,
  runTool,
} from '@/features/assistant/core/tools';

describe('featureRegistry', () => {
  it('assigns unique ids, routes, and navigation chords', () => {
    const ids = FEATURE_ROUTES.map((r) => r.id);
    const routes = FEATURE_ROUTES.map((r) => r.to);
    const chords = FEATURE_ROUTES.map((r) => r.chord).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(routes).size).toBe(routes.length);
    expect(new Set(chords).size).toBe(chords.length);
    expect(Object.keys(buildGoToKeymap())).toHaveLength(chords.length);
  });

  it('gates desktop-only features out of web and mobile navigation', () => {
    const webRail = railFeatureRoutes(false).map((r) => r.id);
    const desktopRail = railFeatureRoutes(true).map((r) => r.id);
    expect(webRail).not.toContain('agents');
    expect(webRail).not.toContain('calendar');
    expect(desktopRail).toContain('agents');
    expect(desktopRail).toContain('calendar');
    expect(mobileFeatureRoutes().map((r) => r.id)).toEqual(['today', 'morning', 'focus', 'library']);
  });
});

describe('assistant tool plugin registry', () => {
  it('registers, invokes, and cleans up custom extension tools', () => {
    const dispose = registerAssistantTool({
      declaration: {
        name: 'echo_extension',
        description: 'Test extension tool.',
        parameters: { type: 'object', properties: { msg: { type: 'string' } } },
      },
      execute: (input) => ({
        kind: 'result',
        content: `echo:${typeof input.msg === 'string' ? input.msg : ''}`,
        note: 'echoed',
      }),
    });

    try {
      expect(listRegisteredAssistantTools().map((t) => t.name)).toContain('echo_extension');
      const outcome = runTool(
        { id: 'c1', name: 'echo_extension', input: { msg: 'hello' } },
        { nodes: [], edges: [], captures: [], events: [] },
        false,
      );
      expect(outcome).toEqual({ kind: 'result', content: 'echo:hello', note: 'echoed' });
    } finally {
      dispose();
    }

    expect(listRegisteredAssistantTools().map((t) => t.name)).not.toContain('echo_extension');
  });
});
