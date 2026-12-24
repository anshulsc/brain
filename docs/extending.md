# Extending Brain

Brain is organized around clean registries and shared contract modules so new features can be added additively without touching unrelated core files.

---

## 1. Adding a New Screen / Feature

1. Create a self-contained feature directory under `src/features/<my-feature>/`.
2. Add a thin lazy route wrapper in `src/routes/<MyFeature>.tsx` (default export) and register it in `src/App.tsx`.
3. Register its metadata and `G <key>` chord in [`src/app/featureRegistry.ts`](../src/app/featureRegistry.ts):
   ```ts
   {
     id: 'analytics',
     to: '/analytics',
     label: 'Analytics',
     chord: 'y',
     inRail: true,
     inMobileBar: false,
     end: true,
   }
   ```
   `src/core/utils/keymap.ts` automatically derives `GO_TO` shortcuts from `FEATURE_ROUTES`.
4. Add the chord row to [`docs/shortcuts.md`](shortcuts.md) (verified automatically by `keymap.test.ts`).
5. Run `npm run check` to verify types, lint boundaries, tests, and the 70 kB lazy-route budget.

---

## 2. Adding a Custom Assistant Tool

Use the extensible tool plugin registry in [`src/features/assistant/core/toolRegistry.ts`](../src/features/assistant/core/toolRegistry.ts):

```ts
import { registerAssistantTool } from '@/features/assistant/core/tools';

const dispose = registerAssistantTool({
  declaration: {
    name: 'summarize_area',
    description: 'Count active projects and tasks in a given area.',
    parameters: {
      type: 'object',
      properties: { area: { type: 'string' } },
      required: ['area'],
    },
  },
  execute: (input, snapshot) => {
    const area = String(input.area ?? '');
    const count = snapshot.nodes.filter((n) => !n.archived && n.areas.includes(area as never)).length;
    return {
      kind: 'result',
      content: JSON.stringify({ area, count }),
      note: `Counted ${String(count)} nodes in ${area}`,
    };
  },
});
```

Write tools should return `{ kind: 'change', change }` so every mutation continues to flow through Brain's approval card UI.

---

## 3. Adding or Customizing a Local CLI Agent

Implement `CliAgentAdapter` (defined in [`shared/ipc/cli.ts`](../shared/ipc/cli.ts)) and register it via [`desktop/services/ai/cli/registry.ts`](../desktop/services/ai/cli/registry.ts):

```ts
import { registerCliAdapter } from './registry.js';

registerCliAdapter({
  id: 'opencode',
  label: 'OpenCode Custom',
  binary: 'opencode',
  authHint: 'Configure your provider key before running.',
  supportsEffort: false,
  models: [{ id: '', label: 'Default' }],
  findExecutable: () => '/usr/local/bin/opencode',
  buildWorkerArgs: (req) => ['run', '--format', 'json', req.prompt],
  parseWorkerStdout: (stdout) => ({ text: stdout.trim() }),
});
```

---

## 4. Adding a Desktop IPC Capability

1. Define the channel name, request/response types, and bridge method signature in `shared/ipc/<domain>.ts` (re-exported from `shared/ipc/index.ts`).
2. Expose the narrow validated wrapper in `desktop/preload/preload.cts`.
3. Register the main-process handler in `desktop/services/<domain>/ipc/` using `fromApp(event)` origin checks and strict input validation.
4. Consume the typed bridge in `src/core/desktop/`.
5. Update the bridge allowlist assertion in `scripts/smoke-mac.mjs` and run `npm run dist:mac && npm run smoke:mac`.

---

## 5. Building a Capability-Gated Plugin

Drop a folder under `<workspace>/.brain/plugins/<my-plugin>/` (or `~/.brain/plugins/<my-plugin>/`) with a `brain-plugin.json` manifest and a Node entry script:

```json
{
  "id": "todo-counter",
  "name": "TODO Counter",
  "version": "1.0.0",
  "description": "Counts open TODO markers in the workspace",
  "entry": "index.mjs",
  "capabilities": ["ui:command", "workspace:read"],
  "commands": [{ "id": "count", "title": "Count TODOs" }]
}
```

Plugins remain **disabled by default** until the user explicitly grants their capabilities in **Inspector → Debug → Plugins**. Entry scripts receive only granted environment bindings (`BRAIN_PLUGIN_COMMAND`, `BRAIN_PLUGIN_ARGS`, and `BRAIN_WORKSPACE_PATH` only when `workspace:read` is granted).

---

## 6. Connecting External Agents via Brain MCP

Brain bundles a standalone zero-dependency MCP stdio server (`scripts/brain-mcp-server.mjs`). Open **Agent Studio → Inspector → Debug → MCP Hub & Brain Server** and click **`.mcp.json`** to copy the ready-to-use config for Claude Code, Codex, Kimi, Cursor, or VS Code. See [docs/agent-harness.md](agent-harness.md) for the full list of MCP tools, `.brain/hooks.json`, `.brain/verify.json`, and `brain.yaml` schemas.
