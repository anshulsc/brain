import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { array, boolean, enum as zEnum, object, record, string, type infer as zInfer } from 'zod';
import { killProcessTree } from '../ai/cli/process.js';
import type {
  OrchPluginCapability,
  OrchPluginInfo,
  OrchPluginRunInput,
  OrchPluginRunResult,
  OrchCreateRunInput,
  OrchHookEvent,
} from '../../../shared/ipc/orchestration.js';
import { CLI_AGENT_IDS } from '../../../shared/ipc/cli.js';
import type { HookEntrySpec } from '../orchestration/hooks.js';
import type { ConfiguredMcpServer } from '../mcp/client.js';

export const ALL_PLUGIN_CAPABILITIES: readonly OrchPluginCapability[] = [
  'workspace:read',
  'agent:launch',
  'graph:read',
  'hooks:register',
  'mcp:provide',
  'ui:command',
] as const;

const capabilitySchema = zEnum([
  'workspace:read',
  'agent:launch',
  'graph:read',
  'hooks:register',
  'mcp:provide',
  'ui:command',
]);

const commandSchema = object({
  id: string().min(1).max(64).regex(/^[a-z0-9._-]+$/i),
  title: string().min(1).max(100),
  description: string().max(240).optional(),
});

const manifestSchema = object({
  id: string().min(1).max(64).regex(/^[a-z0-9._-]+$/i),
  name: string().min(1).max(80),
  version: string().min(1).max(32),
  description: string().max(400).default(''),
  entry: string().min(1).max(160),
  capabilities: array(capabilitySchema).max(6).default([]),
  commands: array(commandSchema).max(20).default([]),
  hooks: array(object({
    event: zEnum(['PreDispatch', 'PostTurn', 'PreComplete', 'OnGateOpened', 'OnRateLimit']),
    command: string().min(1).max(500),
    name: string().max(80).optional(),
    action: zEnum(['deny', 'gate', 'warn']).optional(),
    injectStdout: boolean().optional(),
  })).max(20).default([]),
  mcpServers: record(string(), object({
    command: string().min(1).max(400).optional(),
    args: array(string().max(400)).max(32).default([]),
    env: record(string(), string()).optional(),
    url: string().max(500).optional(),
    headers: record(string(), string()).optional(),
  })).default({}),
});

type PluginManifest = zInfer<typeof manifestSchema>;

const launchActionSchema = object({
  action: zEnum(['launchRun']).optional(),
  objective: string().trim().min(1).max(2_000),
  repoPath: string().optional(),
  tasks: array(object({
    id: string().optional(),
    title: string().min(1).max(200),
    spec: string().min(1).max(8_000),
    agentId: zEnum(CLI_AGENT_IDS),
    model: string().optional(),
    permissionMode: zEnum(['read-only', 'ask', 'workspace-write', 'full-access']).optional(),
    worktreeMode: zEnum(['none', 'current', 'new-branch']).optional(),
  })).min(1).max(20).optional(),
});

const grantsStoreSchema = record(
  string(),
  object({
    enabled: boolean(),
    grantedCapabilities: array(capabilitySchema),
  }),
);

type PluginGrantsStore = Record<
  string,
  { enabled: boolean; grantedCapabilities: OrchPluginCapability[] }
>;

function resolveJailedEntry(pluginDir: string, entryRel: string): string {
  const realRoot = realpathSync(resolve(pluginDir));
  const full = resolve(realRoot, entryRel);
  if (!full.startsWith(`${realRoot}${sep}`)) {
    throw new Error('Plugin entry must reside within its plugin directory.');
  }
  if (!existsSync(full)) {
    throw new Error(`Plugin entry not found: ${entryRel}`);
  }
  const realEntry = realpathSync(full);
  if (!realEntry.startsWith(`${realRoot}${sep}`)) {
    throw new Error('Plugin entry symlink escapes plugin directory.');
  }
  return realEntry;
}

export class PluginHost {
  private readonly grantsPath: string;
  private readonly userPluginsDir: string;
  private readonly activeChildren = new Set<ChildProcess>();
  private readonly childKillers = new WeakMap<ChildProcess, () => void>();
  private readonly manifests = new Map<string, PluginManifest>();
  private readonly knowledgeSnapshotPath: string | undefined;
  private readonly launchRun: ((input: OrchCreateRunInput) => unknown) | undefined;
  private readonly approveLaunch: ((input: OrchCreateRunInput) => Promise<boolean> | boolean) | undefined;

  constructor(options: {
    grantsPath: string;
    userPluginsDir?: string;
    knowledgeSnapshotPath?: string;
    launchRun?: (input: OrchCreateRunInput) => unknown;
    approveLaunch?: (input: OrchCreateRunInput) => Promise<boolean> | boolean;
  }) {
    this.grantsPath = options.grantsPath;
    this.userPluginsDir = options.userPluginsDir ?? join(homedir(), '.brain', 'plugins');
    this.knowledgeSnapshotPath = options.knowledgeSnapshotPath;
    this.launchRun = options.launchRun;
    this.approveLaunch = options.approveLaunch;
  }

  private loadGrants(): PluginGrantsStore {
    if (!existsSync(this.grantsPath)) return {};
    try {
      const parsed = grantsStoreSchema.safeParse(JSON.parse(readFileSync(this.grantsPath, 'utf8')));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  private saveGrants(store: PluginGrantsStore): void {
    mkdirSync(dirname(this.grantsPath), { recursive: true });
    const tmp = `${this.grantsPath}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    renameSync(tmp, this.grantsPath);
  }

  listPlugins(workspacePath: string | null): OrchPluginInfo[] {
    this.manifests.clear();
    const grants = this.loadGrants();
    const roots: Array<{ dir: string; source: string }> = [];
    if (workspacePath) {
      roots.push({ dir: join(workspacePath, '.brain', 'plugins'), source: 'workspace' });
    }
    roots.push({ dir: this.userPluginsDir, source: 'user' });

    const seen = new Set<string>();
    const plugins: OrchPluginInfo[] = [];

    for (const root of roots) {
      if (!existsSync(root.dir)) continue;
      let entries: string[];
      try {
        entries = readdirSync(root.dir);
      } catch {
        continue;
      }
      for (const folder of entries) {
        const dirPath = join(root.dir, folder);
        const manifestPath = join(dirPath, 'brain-plugin.json');
        if (!existsSync(manifestPath)) continue;
        try {
          const parsed = manifestSchema.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));
          if (!parsed.success) {
            plugins.push({
              id: folder,
              name: folder,
              version: '0.0.0',
              description: '',
              source: root.source,
              dirPath,
              entry: '',
              declaredCapabilities: [],
              grantedCapabilities: [],
              enabled: false,
              commands: [],
              error: 'Invalid brain-plugin.json manifest.',
            });
            continue;
          }
          const m = parsed.data;
          this.manifests.set(m.id, m);
          if (seen.has(m.id)) continue;
          seen.add(m.id);
          const grant = grants[m.id];
          const granted = grant
            ? grant.grantedCapabilities.filter((c) => m.capabilities.includes(c))
            : [];
          plugins.push({
            id: m.id,
            name: m.name,
            version: m.version,
            description: m.description,
            source: root.source,
            dirPath,
            entry: m.entry,
            declaredCapabilities: m.capabilities,
            grantedCapabilities: granted,
            enabled: grant?.enabled === true,
            commands: m.commands.map((c) => ({
              id: c.id,
              title: c.title,
              ...(c.description !== undefined ? { description: c.description } : {}),
            })),
          });
        } catch (err) {
          plugins.push({
            id: folder,
            name: folder,
            version: '0.0.0',
            description: '',
            source: root.source,
            dirPath,
            entry: '',
            declaredCapabilities: [],
            grantedCapabilities: [],
            enabled: false,
            commands: [],
            error: err instanceof Error ? err.message : 'Failed to load plugin manifest.',
          });
        }
      }
    }
    return plugins;
  }

  setPluginEnabled(
    workspacePath: string | null,
    pluginId: string,
    enabled: boolean,
    grantedCapabilities: readonly OrchPluginCapability[],
  ): OrchPluginInfo | null {
    const plugins = this.listPlugins(workspacePath);
    const target = plugins.find((p) => p.id === pluginId);
    if (!target || target.error) return null;

    const safeGranted = grantedCapabilities.filter((cap) =>
      target.declaredCapabilities.includes(cap),
    );
    const store = this.loadGrants();
    store[pluginId] = { enabled, grantedCapabilities: safeGranted };
    this.saveGrants(store);
    return { ...target, enabled, grantedCapabilities: safeGranted };
  }

  runPluginCommand(input: OrchPluginRunInput): Promise<OrchPluginRunResult> {
    const started = Date.now();
    const plugin = this.listPlugins(input.workspacePath).find((p) => p.id === input.pluginId);
    if (!plugin) {
      return Promise.reject(new Error(`Plugin "${input.pluginId}" was not found.`));
    }
    if (plugin.error) {
      return Promise.reject(new Error(`Plugin "${plugin.id}" has manifest errors: ${plugin.error}`));
    }
    if (!plugin.enabled) {
      return Promise.reject(new Error(`Plugin "${plugin.name}" is disabled. Grant its capabilities first.`));
    }
    if (!plugin.grantedCapabilities.includes('ui:command')) {
      return Promise.reject(
        new Error(`Plugin "${plugin.name}" lacks the granted "ui:command" capability.`),
      );
    }
    const cmd = plugin.commands.find((c) => c.id === input.commandId);
    if (!cmd) {
      return Promise.reject(new Error(`Plugin command "${input.commandId}" not declared.`));
    }

    const entryPath = resolveJailedEntry(plugin.dirPath, plugin.entry);
    const grantedSet = new Set(plugin.grantedCapabilities);
    const serializedArgs = JSON.stringify(input.args ?? {});
    if (Buffer.byteLength(serializedArgs) > 64 * 1024) {
      return Promise.reject(new Error('Plugin arguments exceed the 64 KB limit.'));
    }

    // Construct a strict minimal environment exposing ONLY explicitly granted capabilities.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      ELECTRON_RUN_AS_NODE: '1',
      BRAIN_PLUGIN_ID: plugin.id,
      BRAIN_PLUGIN_COMMAND: cmd.id,
      BRAIN_PLUGIN_CAPABILITIES: plugin.grantedCapabilities.join(','),
      BRAIN_PLUGIN_ARGS: serializedArgs,
      ...(grantedSet.has('workspace:read') && input.workspacePath
        ? { BRAIN_WORKSPACE_PATH: input.workspacePath }
        : {}),
      ...(grantedSet.has('graph:read') && this.knowledgeSnapshotPath
        ? { BRAIN_KNOWLEDGE_SNAPSHOT: this.knowledgeSnapshotPath }
        : {}),
    };

    return new Promise<OrchPluginRunResult>((resolvePromise) => {
      const child = spawn(process.execPath, [entryPath], {
        cwd: grantedSet.has('workspace:read') && input.workspacePath ? input.workspacePath : plugin.dirPath,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      const killChild = killProcessTree(child);
      this.activeChildren.add(child);
      this.childKillers.set(child, killChild);
      let out = '';
      const append = (chunk: string): void => {
        if (out.length < 32_000) out += chunk.slice(0, 32_000 - out.length);
      };
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', append);
      child.stderr.on('data', append);

      const timer = setTimeout(() => {
        killChild();
      }, 10_000);
      timer.unref();

      child.once('close', (code) => {
        void (async () => {
          clearTimeout(timer);
          this.activeChildren.delete(child);
          const launchNote = code === 0 && grantedSet.has('agent:launch')
            ? await this.launchFromOutput(plugin.id, out)
            : '';
          resolvePromise({
            pluginId: plugin.id,
            commandId: cmd.id,
            ok: code === 0,
            output: `${out.trim()}${launchNote}` || (code === 0 ? '(no output)' : `Exited with code ${String(code ?? 1)}`),
            durationMs: Date.now() - started,
          });
        })().catch((error: unknown) => {
          resolvePromise({
            pluginId: plugin.id,
            commandId: cmd.id,
            ok: false,
            output: error instanceof Error ? error.message : String(error),
            durationMs: Date.now() - started,
          });
        });
      });
      child.once('error', (err) => {
        clearTimeout(timer);
        this.activeChildren.delete(child);
        resolvePromise({
          pluginId: plugin.id,
          commandId: cmd.id,
          ok: false,
          output: err.message,
          durationMs: Date.now() - started,
        });
      });
    });
  }

  private async launchFromOutput(pluginId: string, output: string): Promise<string> {
    for (const line of output.trim().split('\n').reverse()) {
      if (!line.trim().startsWith('{')) continue;
      try {
        const parsed = launchActionSchema.safeParse(JSON.parse(line) as unknown);
        if (!parsed.success || parsed.data.action !== 'launchRun') continue;
        if (!this.launchRun || !this.approveLaunch) return '\nAgent launch unavailable.';
        const input: OrchCreateRunInput = {
          objective: parsed.data.objective,
          ...(parsed.data.repoPath ? { repoPath: parsed.data.repoPath } : {}),
          tasks: (parsed.data.tasks ?? []).map((task) => ({
            title: task.title,
            spec: task.spec,
            agentId: task.agentId,
            worktreeMode: task.worktreeMode ?? 'current',
            ...(task.id !== undefined ? { id: task.id } : {}),
            ...(task.model !== undefined ? { model: task.model } : {}),
            ...(task.permissionMode !== undefined ? { permissionMode: task.permissionMode } : {}),
          })),
        };
        if (!await this.approveLaunch(input)) return '\nAgent launch declined by user.';
        await this.launchRun(input);
        return `\nPlugin ${pluginId} launched an approved agent run.`;
      } catch {
        continue;
      }
    }
    return '';
  }

  listRegisteredHooks(workspacePath: string | null, event: OrchHookEvent): HookEntrySpec[] {
    return this.listPlugins(workspacePath).filter((plugin) => plugin.enabled && plugin.grantedCapabilities.includes('hooks:register')).flatMap((plugin) => {
      const manifest = this.manifests.get(plugin.id);
      return (manifest?.hooks ?? []).filter((hook) => hook.event === event).map((hook) => ({
        name: hook.name ?? `${plugin.id}:${event}`,
        command: hook.command,
        timeoutMs: 30_000,
        onBlock: hook.action ?? (event === 'PreDispatch' || event === 'PreComplete' ? 'deny' : 'warn'),
        injectOutput: hook.injectStdout === true,
      }));
    });
  }

  listProvidedMcpServers(workspacePath: string | null): ConfiguredMcpServer[] {
    return this.listPlugins(workspacePath).filter((plugin) => plugin.enabled && plugin.grantedCapabilities.includes('mcp:provide')).flatMap((plugin) => {
      const manifest = this.manifests.get(plugin.id);
      return Object.entries(manifest?.mcpServers ?? {}).map(([name, server]) => ({
        name,
        transport: server.command ? 'stdio' as const : 'http' as const,
        ...(server.command ? { command: server.command } : {}),
        args: server.args,
        ...(server.env ? { env: server.env } : {}),
        ...(server.url ? { url: server.url } : {}),
        ...(server.headers ? { headers: server.headers } : {}),
        source: `plugin:${plugin.id}`,
      }));
    });
  }

  closeAll(): void {
    for (const child of this.activeChildren) this.childKillers.get(child)?.();
    this.activeChildren.clear();
  }
}
