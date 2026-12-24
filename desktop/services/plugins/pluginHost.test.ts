import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OrchCreateRunInput } from '../../../shared/ipc/orchestration.js';
import { PluginHost } from './pluginHost.js';

describe('capability-gated plugin runtime', () => {
  it('exposes only granted resources and requires approval for launch actions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-plugin-host-'));
    const pluginsDir = join(dir, 'plugins');
    const pluginDir = join(pluginsDir, 'demo');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'brain-plugin.json'), JSON.stringify({
      id: 'demo', name: 'Demo', version: '1.0.0', entry: 'entry.mjs',
      capabilities: ['workspace:read', 'graph:read', 'agent:launch', 'hooks:register', 'mcp:provide', 'ui:command'],
      commands: [{ id: 'run', title: 'Run' }],
      hooks: [{ event: 'PreDispatch', command: 'git status --short', injectStdout: true }],
      mcpServers: { demo: { command: process.execPath, args: ['server.mjs'] } },
    }));
    writeFileSync(join(pluginDir, 'entry.mjs'), `
console.log(JSON.stringify({ graph: process.env.BRAIN_KNOWLEDGE_SNAPSHOT ?? '', workspace: process.env.BRAIN_WORKSPACE_PATH ?? '' }));
console.log(JSON.stringify({ action: 'launchRun', objective: 'Approved plugin task', tasks: [{ title: 'Run', spec: 'Verify plugin integration', agentId: 'kimi' }] }));
`);
    const launched: OrchCreateRunInput[] = [];
    const host = new PluginHost({
      grantsPath: join(dir, 'grants.json'),
      userPluginsDir: pluginsDir,
      knowledgeSnapshotPath: '/private/snapshot.json',
      approveLaunch: () => true,
      launchRun: (input) => { launched.push(input); },
    });
    try {
      const capabilities = ['workspace:read', 'graph:read', 'agent:launch', 'hooks:register', 'mcp:provide', 'ui:command'] as const;
      host.setPluginEnabled(dir, 'demo', true, capabilities);
      const result = await host.runPluginCommand({ pluginId: 'demo', commandId: 'run', workspacePath: dir });
      expect(result.ok).toBe(true);
      expect(result.output).toContain('/private/snapshot.json');
      expect(result.output).toContain(dir);
      expect(launched).toHaveLength(1);
      expect(launched[0]?.objective).toBe('Approved plugin task');
      expect(host.listRegisteredHooks(dir, 'PreDispatch')).toHaveLength(1);
      expect(host.listProvidedMcpServers(dir)[0]?.source).toBe('plugin:demo');

      host.setPluginEnabled(dir, 'demo', true, ['ui:command']);
      const restricted = await host.runPluginCommand({ pluginId: 'demo', commandId: 'run', workspacePath: dir });
      expect(restricted.output).toContain('"graph":""');
      expect(restricted.output).toContain('"workspace":""');
      expect(launched).toHaveLength(1);
      expect(host.listRegisteredHooks(dir, 'PreDispatch')).toHaveLength(0);
      expect(host.listProvidedMcpServers(dir)).toHaveLength(0);
    } finally {
      host.closeAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
