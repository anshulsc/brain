# Agent Studio & Deterministic Harness Guide

Brain ships a local-first multi-CLI Agent Studio IDE built around a deterministic harness control plane in `desktop/services/`. Every coding CLI (`claude`, `kimi`, `gemini`, `codex`, `agy`, `opencode`) benefits from the exact same safety, verification, observability, and knowledge-graph primitives.

---

## 1. OS-Level Sandbox (macOS Seatbelt)

CLI workers run inside dynamically generated macOS `sandbox-exec` profiles mapped from Brain's `permissionMode`:

| Mode | Filesystem Policy |
| --- | --- |
| `read-only` | Reads workspace + CLI config dirs; denies all writes outside `/tmp` and scratch dir; blocks `~/.ssh`, `~/.aws`, and Keychain paths. |
| `workspace-write` / `ask` | Allows writes **only** inside the assigned workspace/worktree and CLI session state directories; denies reads to sensitive credential folders. |
| `full-access` | Unsandboxed (explicit opt-in per task). |

---

## 2. Per-Turn Git Checkpoints & Session Fork / Best-of-N Race

- **Automatic Checkpoints:** Before every worker turn, Brain snapshots staged, unstaged, and untracked files onto a hidden ref (`refs/brain-checkpoints/<runId>/<checkpointId>`) without polluting your stash or commit history. Hover any message turn to restore workspace state in one click (creating an automatic reversible pre-restore backup).
- **Session Forking:** Click the **Compact & Handoff → Fork** action in the session header to clone your current uncommitted workspace state into an isolated sibling git worktree and branch off an alternative strategy.
- **Best-of-N Parallel Race:** Dispatch the same task across 2+ agents in `new-branch` worktrees, compare their verification status, diff, and token usage in the **Race Contenders** bar, and click **Adopt winner** to atomically transplant the winning changes (modified, deleted, and untracked files) back onto your main repo with instant undo.

---

## 3. Deterministic Verification Loops (`.brain/verify.json`)

Configure deterministic checks that Brain executes automatically after any turn modifying files:

```json
{
  "enabled": true,
  "onlyWhenDirty": true,
  "maxRetries": 2,
  "commands": [
    { "name": "typecheck", "command": "npm run typecheck", "timeoutMs": 60000 },
    { "name": "lint", "command": "npm run lint", "timeoutMs": 60000 }
  ]
}
```

If any check fails, Brain feeds the compact failure tail back into the worker session up to `maxRetries` times before settling.

---

## 4. Lifecycle Hooks (`.brain/hooks.json`)

Run deterministic shell guardrails or context injectors at five lifecycle points (`PreDispatch`, `PostTurn`, `PreComplete`, `OnGateOpened`, `OnRateLimit`):

```json
{
  "hooks": [
    {
      "event": "PreDispatch",
      "name": "inject-git-status",
      "command": "git status --short",
      "injectStdout": true,
      "action": "warn"
    },
    {
      "event": "PreComplete",
      "name": "protect-rules",
      "command": "git diff --name-only | grep -q '^firestore\\.rules$' && exit 1 || exit 0",
      "action": "gate"
    }
  ]
}
```

- `action: "warn"` logs trace output in Inspector → Debug.
- `action: "gate"` pauses completion and opens a human Decision Gate.
- `action: "deny"` blocks the dispatch/completion outright.

---

## 5. Workspace Environment Recipes (`brain.yaml`)

Define fast worktree bootstrapping at the repository root in `brain.yaml` (or `.brain/workspace.yaml`):

```yaml
copyFiles:
  - .env.local
symlinkPaths:
  - node_modules
setup:
  - npm run prepare
verify:
  - npm run typecheck
```

Brain also scans active localhost listening ports belonging to your workspace and surfaces clickable `:<port>` pills in the status bar and Inspector → Debug.

---

## 6. Brain-as-MCP-Server & Native MCP Client Hub

Brain mirrors your non-archived Knowledge Graph nodes and local temporal memories into an atomic `0o600` local snapshot and bundles a standalone zero-dependency stdio JSON-RPC 2.0 MCP server (`brain-mcp-server.mjs`).

1. Open **Inspector → Debug → MCP Hub & Brain Server** and click **`.mcp.json`** to copy the ready-to-paste config for Claude Code, Codex, Kimi, Cursor, or VS Code.
2. Exposed MCP tools:
   - `brain_search_nodes` — search nodes by query, type, or tag
   - `brain_get_node` — read a full node document by ID
   - `brain_search_memory` — search local temporal memory observations
   - `brain_list_recent_sessions` — list recent Brain orchestration runs
   - `brain_propose_note` — write a draft note proposal into Brain's MCP inbox; review it under **Inbox → Agent Proposals**, then promote it to a graph node or dismiss it
3. Workspace `.mcp.json` and `~/.brain/mcp.json` servers are automatically discovered over stdio or Streamable HTTP (HTTPS or loopback HTTP only), can be probed directly from the Debug Inspector, and run through the approval-gated JSON tool tester. Stdio sessions are pooled with a 60-second idle TTL. Approved configured tools also appear in the Assistant's dynamic tool list; execution still requires the owner's approval card.

---

## 7. Universal AI Session Vault (`⌘P → Vault`)

Brain indexes both its own `orchestration.sqlite` runs and external CLI transcripts on disk (`~/.claude`, `~/.codex`, `~/.gemini`, `~/.kimi-code`, `~/.kimi`, OpenCode, and Antigravity) into a local SQLite **FTS5** index (`session-vault.sqlite`). Press `⌘P` inside Agent Studio and switch to **Vault** to full-text search across every past coding session. Agent chips and the **This workspace** toggle narrow results without leaving the keyboard launcher.

Opening an external session shows its role-preserving Markdown transcript (capped at 256 KiB) and session metadata. From there, **Resume in Agent Studio** uses the original native CLI session ID when available, or a structured transcript compaction otherwise. **Open in PTY** hands the same session to the interactive terminal, and **Save as Node / ADR** creates a full editable Brain note or decision draft.

---

## 8. Interactive POSIX PTY, ACP, Preview Browser & Design Mode

- **Interactive PTY (`+ → Terminal` or Chat Header → `PTY`):** Spawns a real POSIX pseudo-terminal via `brain-pty-bridge.py` (no native C++ rebuilds) for interactive shells or resuming a Chat session's CLI directly by `sessionId`.
- **ACP Transport (`desktop/services/ai/cli/acp.ts`):** Native JSON-RPC 2.0 Agent Client Protocol client with typed tool streams and permission policy enforcement.
- **Embedded Preview Browser (`+ → Preview` or status-bar `:<port>`):** Up to three isolated localhost-only Electron `WebContentsView`s, LRU-evicted when another preview is opened. Toggle **Design Mode** to hover/click any DOM element and send its CSS selector, outerHTML, computed styles, React component hint, and cropped screenshot directly to your agent. Page and element screenshots are saved under the workspace's `.brain/tmp/` and attached as real `#file:` prompt chips. Workers can also inspect the active preview via `brain-orch browser screenshot` or `brain-orch browser eval --expr "document.title"`.

---

## 9. Scheduled Automations (`SOUL.md` / `MEMORY.md`) & Language Intelligence

- **Automations (`+ → Bots`):** Create local cron schedules (`@weekdays`, `@daily`, `@hourly`, `@weekly`, or 5-field cron). Each bot maintains editable `SOUL.md` and `MEMORY.md` files under `<workspace>/.brain/bots/<slug>/`. Runs change status only after actual settlement, record worker summaries, and appear in the **Review Inbox** until reviewed. Unfocused-window completions and decision gates use native macOS notifications with a mute toggle.
- **TypeScript LSP Micro-Sensor:** Persistent per-workspace `tsserver` sidecar highlights error/warning lines in the Code Editor gutter, provides a collapsible **Problems** drawer with **Fix with Agent**, and logs post-turn TypeScript diagnostics into agent telemetry.

---

## 10. Detached Daemon (`braind`) & Capability-Gated Plugin SDK

- **`braind`:** Start/stop from **Inspector → Debug → Background Daemon**. Listens on `~/.brain/braind.sock` (`0o600`) with a per-start `0o600` auth token (`ping`, `status`, `listRuns`, `listAutomations`, `shutdown`). Its 60-second scheduler runs due automations while the GUI is closed; SQLite WAL plus a per-automation/per-minute lock prevents duplicate GUI/daemon execution, and direct CLI outcomes are persisted as normal orchestration runs.
- **Plugins:** Place manifests in `<workspace>/.brain/plugins/<name>/brain-plugin.json` or `~/.brain/plugins/<name>/brain-plugin.json`:

```json
{
  "id": "repo-summary",
  "name": "Repo Summary",
  "version": "1.0.0",
  "description": "Prints quick repository metrics",
  "entry": "index.mjs",
  "capabilities": ["ui:command", "workspace:read"],
  "commands": [
    { "id": "summary", "title": "Print Summary" }
  ]
}
```

Plugins default to **disabled** until you explicitly grant their declared capabilities in **Inspector → Debug → Plugins**. Supported capabilities: `workspace:read`, `agent:launch`, `graph:read`, `hooks:register`, `mcp:provide`, `ui:command`.

---

## 11. Scoped Rules, Reusable Skills & Correction Memory

- **Rules:** Brain loads `.brain/rules/*.md`, `.cursor/rules/*.mdc`, and `~/.brain/rules/*.md`. Frontmatter supports `description`, `globs`, and `alwaysApply`. Rules apply to every task when enabled, or match referenced `#file:` chips and current git-modified paths. Injected filenames appear in **Inspector → Debug → Instruction files**. The combined rule context is capped at 32 KiB.
- **Skills:** Place reusable `SKILL.md` files in `.brain/skills/<name>/`, `.claude/skills/<name>/`, or `~/.brain/skills/<name>/`. Type `/` at the start of either launch or follow-up composer for keyboard-navigable completion. Brain resolves `/skill-name [task]` in the coordinator and injects at most 16 KiB of skill instructions; worker frontends do not substitute prompt text themselves.
- **Remember as Rule:** Hover a user correction in Chat or use the bookmark action on an inline diff review comment. Brain writes `.brain/rules/<slug>.md` atomically through a workspace-jailed IPC handler, with an optional copy saved to the Knowledge Graph as a `#rule` note.

---

## 12. Spec Studio: Markdown Specifications → Agent DAGs

Open **+ → Spec** to author a specification entirely inside the selected workspace. Each spec is a folder of ordinary Markdown files, not a Firestore document:

```text
.brain/specs/<slug>/
  requirements.md   # user stories and EARS acceptance criteria
  design.md        # architecture, contracts, diagrams, verification plan
  tasks.md         # dependency-ordered implementation checklist
```

- **Drafting and import:** Create a spec from the EARS starter structure, import a Brain node into requirements, or use **Draft with Agent** for a read-only planning pass. Save All writes changed artifacts atomically behind the workspace and symlink jail.
- **Task syntax:** `tasks.md` accepts unchecked/checked items with optional `[T1]` keys, `(deps: T1, T2)`, `[agent: kimi]`, `[model: …]`, `[mode: read-only]`, indented details, and a `— files: src/a.ts, src/b.ts` suffix.
- **Launch:** **Launch DAG** compiles unchecked items in topological order, rejects duplicate/unknown dependencies and cycles, and keeps dependencies on already completed items out of the new run. Multi-task launches default to isolated branches.
- **Synchronization:** Compiler-produced task specs retain their spec slug and task key. When such a task settles successfully, the coordinator atomically checks its matching box in `tasks.md`; failed or unfinished tasks are not checked. A missing or externally removed spec cannot change the orchestration outcome.

Example checklist item:

```md
- [ ] [T2] Add parser regressions (deps: T1) [agent: claude] [model: sonnet] — files: src/parser.ts, src/parser.test.ts
```

---

## 13. Merkle Repo Maps & Multi-Language LSP

- **`#repomap` context:** Attach it from either agent composer to generate a compact architectural outline from real source files. The local `repo-index.sqlite` cache stores SHA-256 content hashes, file symbols/import edges, and directory Merkle hashes. Indexing honors `.gitignore`, caps files and source sizes, and skips unchanged files. TypeScript, JavaScript, Python, Go, Rust, and Swift structures feed a 15-iteration Personalized PageRank biased toward open files, `#file` chips, and modified paths. Rendered output is strictly capped (2,000 estimated tokens by default, using four characters per token).
- **Language intelligence:** In addition to the TypeScript sidecar, Brain discovers locally installed `pyright-langserver` or `ruff` for Python, `rust-analyzer`, `gopls`, and `sourcekit-lsp`. Their standard LSP streams provide diagnostics, hover, and Cmd/Ctrl-click definitions in the editor and Problems drawer. At most two generic stdio clients remain live with LRU eviction and process-tree cleanup; missing servers produce an unavailable result rather than a bundled fallback.
- Repo maps and language-server caches are Mac-local development aids. They do not become Brain nodes or upload the workspace to Firestore.

---

## 14. Git Workbench, BugBot & Review Surfaces

- **Git Workbench (`+ → Git`):** Inspect staged, unstaged, untracked, and conflicted files; stage/unstage, commit, switch/create branches, and stash/pop through argument-array Git calls inside the authorized workspace. Discard requires a hidden safety checkpoint before replacing a file.
- **GitHub PRs and CI:** With an authenticated local `gh`, the workbench reads PR and check status, creates normal or draft PRs, imports unresolved review threads as agent prompts, and fetches capped failing-check logs for a **Fix with Agent** turn. No separate GitHub credential store is introduced.
- **Independent BugBot:** **Run BugBot** sends the current unified diff to a read-only reviewer, preferably a different CLI from the author. Findings are schema-validated (`file`, `line`, severity, explanation, and optional suggested fix), then rendered inline with **Send finding to agent** and dismissal actions. BugBot is a review aid, not a replacement for verification.
- **Editable multi-buffer review:** Inspector → Changes switches between the ordinary unified diff and a lazy-loaded multi-buffer view. Edit hunk-scoped content across files, accept or revert individual hunks, and retain review comments without opening each file separately. Saves use modification-time conflict checks rather than silently overwriting concurrent edits.
- **Checkpoint inspection:** A turn checkpoint pill now offers **View turn diff** as well as restore. The dialog compares that immutable snapshot with the current HEAD/workspace state, reports file/line totals, and caps very large patches at 120,000 characters; restore retains its separate pre-restore backup.

---

## 15. Estimated Cost Budgets & Resource Hibernation

- **Durable usage ledger:** Each completed CLI usage report is stored once per dispatch turn in `orchestration.sqlite` (`dispatch_usage`), including input/cached/output tokens, model, workspace, timestamp, and nullable estimated USD cost. Analytics aggregate this ledger by run, workspace, local day, and model; unpriced entries remain visible and are excluded from estimated-cost totals rather than treated as free.
- **Local price resolution:** Exact or longest-prefix wildcard overrides live in `~/.brain/pricing.json` and take precedence over built-in model prices and agent defaults. For example:

```json
{
  "models": {
    "my-local-model": {
      "inputPerMillionUsd": 0,
      "cachedInputPerMillionUsd": 0,
      "outputPerMillionUsd": 0
    }
  }
}
```

  These values are local estimates, not provider invoices or real-time price discovery.
- **Budget guardrails:** Run creation accepts a positive `budgetUsd` cap (or `null` for no cap), persisted on the run. Crossing 80% records a warning; reaching 100% opens an **Extend budget / Stop run** decision gate before the next turn. Approving an extension raises the cap before resuming. Inspector → Debug and the session budget pill show estimated spend, model breakdowns, recent daily totals, and unpriced-turn counts.
- **Automatic hibernation:** After the main window has been hidden/minimized for three minutes, or an inactive Preview/PTY tab has been idle for fifteen minutes, Brain can hibernate eligible previews, PTYs, language servers, and watchers. Busy foreground commands and resources exempted by active agent runs are skipped. Previews preserve lightweight URL/scroll state, and clicking a hibernated resource wakes it on demand. Inspector → Debug exposes live main/renderer memory, per-resource status, manual **Hibernate idle resources**, refresh, and wake controls.


---

## 16. Command Launcher, Shared Editor Buffers & Activity Replay

- **Quick Open commands:** Press `⌘P` and choose **Commands** to fuzzy-search new agent sessions, terminals, previews, Git, specs, changes, split view, and the Inspector. Files and the AI Session Vault remain available in the same dialog; arrows, Home/End, Enter, and Escape work from the search field.
- **CodeMirror editor:** Code files use CodeMirror 6 with lazy language parsers, undo history, folding, multiple selections, search/replace, and existing LSP navigation. Buffers are shared by workspace and relative path. Clean buffers follow disk updates; dirty buffers retain their draft and offer explicit reload or overwrite when the disk revision changes.
- **Durable activity:** ACP turns append normalized text, tool, permission, verification, checkpoint, and lifecycle events to `orchestration.sqlite`. Each dispatch has an ordered, idempotent sequence available through `getActivitySince(dispatchId, afterSequence)`. Chat catches up after gaps or reconnects and shows only the latest turn's stream; earlier replies still come from persisted messages. Unfinished or unproven actions become `outcome_unknown`, while legacy CLI sessions retain their output-tail rendering.
