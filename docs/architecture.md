# Architecture

Brain runs as one React + TypeScript application across three shells: **Web**, **Mobile PWA**, and **macOS Desktop (Electron + Swift)**.

## Layer Diagram

```text
src/routes/ & src/features/  ──▶  src/core/data/{queries,mutations}  ──▶  Firestore
                             ──▶  src/core/domain/ (pure logic)
                             ──▶  src/core/state/  (Zustand UI state)
                             ──▶  src/core/desktop/ ──▶ shared/ipc/ ◀── desktop/preload/ ◀── desktop/services/
                                                                                                    │
                                                                                                    ▼
                                                                                             native/*.swift
```

## Module Boundaries (Enforced by ESLint)

1. **`shared/ipc/`** — Single source of truth for IPC channel names, payload types, and bridge interfaces (`ai.ts`, `cli.ts`, `orchestration.ts`, `calendar.ts`, `widgets.ts`, `handsfree.ts`, `commands.ts`). Pure TypeScript with zero Electron, Node, Firebase, or DOM imports.
2. **`src/core/data/`** — The explicit Firebase SDK boundary. Only `src/core/data/**` and `src/types/**` may import `firebase/*`. Every Firestore read is validated with Zod (`schema.ts`); malformed documents are logged and skipped.
3. **`src/core/domain/`** — Pure, unit-tested engines for graph physics/layout helpers, garden layout, morning cards, weekly review, search, sharing allowlists, and event aggregation.
4. **`src/core/state/`** — Transient UI-only Zustand stores (`ui`, `session`, `theme`, `toast`, `overlayStack`, `navigation`, `sync`). Firestore application data is never duplicated into Zustand.
5. **`src/features/`** — Vertical feature slices:
   - `agents/{studio,chat,cli,editor,dag}` — Agent Studio IDE and command launcher, Claude-style chat with incremental ACP activity replay, CLI terminal view, CodeMirror 6 editor with shared conflict-safe document buffers and lazy language parsers, Markdown split preview, PDFKit viewer, DAG builder.
   - `assistant/` — Floating assistant panel, memory system, multi-account quota panel, voice/live runtime, and extensible tool registry.
   - `nodes/`, `graph/`, `garden/`, `table/`, `notebook/`, `calendar/`, `handsfree/`, `sharing/`, `settings/`.
6. **`desktop/main/`, `desktop/preload/`, `desktop/services/`** — Main-process lifecycle (`main.ts`, `window.ts`, `menu.ts`, `security.ts`, `visualProtocol.ts`), sandboxed preload (`preload.cts`), and isolated domain services:
   - `services/ai/{providers,accounts,cli,media,notes,live,ipc}` — includes macOS Seatbelt sandboxing (`cli/sandbox.ts`) and ACP JSON-RPC 2.0 transport (`cli/acp.ts`).
   - `services/orchestration/` — Local `node:sqlite` run/task/dispatch/checkpoint/message store plus sequenced, idempotent `activity_events` for normalized ACP text/tool/permission/lifecycle replay, git worktrees, per-turn checkpoints, deterministic verification loops, lifecycle hooks, `brain.yaml` recipes, port scanner, recursive workspace watcher, Unix socket worker bridge, and PDFKit helper wrapper.
   - `services/mcp/` — Atomic `0o600` Knowledge Graph/Memory mirror, Brain-as-MCP-Server (`scripts/brain-mcp-server.mjs`), and workspace `.mcp.json` client hub.
   - `services/vault/` — SQLite FTS5 Universal AI Session Vault indexing Brain runs and external CLI transcripts.
   - `services/pty/` — Zero-native-addon POSIX PTY host (`scripts/brain-pty-bridge.py`) and Chat ↔ CLI resume handoff.
   - `services/preview/` — Isolated localhost-only Electron `WebContentsView` controller with Design Mode DOM element grabbing.
   - `services/automations/` — Local 5-field cron scheduler & transparent Markdown bot runner (`SOUL.md` / `MEMORY.md`).
   - `services/lsp/` — Persistent per-workspace `tsserver` diagnostics micro-sensor.
   - `services/daemon/` & `services/plugins/` — Detached `braind` Unix-socket daemon (`scripts/braind.mjs`) and Zod-validated capability-gated plugin host.
   - `services/calendar/`, `services/widgets/`, `services/computer/`, `services/handsfree/`.

## Security & Trust Model

- **Cloud data:** `firestore.rules` authorizes all reads and writes. Owner collections sit at the root; invited members' private spaces live under `users/{uid}/` with zero implicit owner backdoor.
- **Desktop renderer:** Served exclusively over `brain://app` with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP, and origin-checked IPC (`fromApp(event)`).
- **Sandboxed agent artifacts & previews:** Inline chat visuals are served over `brain-visual://` with a zero-network CSP inside `sandbox="allow-scripts"` iframes. Embedded previews run inside an isolated non-persistent `temp:brain-preview` `WebContentsView` strictly allowlisted to localhost loopback URLs.
- **Local runtime isolation:** CLI workers run inside dynamic macOS Seatbelt (`sandbox-exec`) profiles; local MCP snapshots, `braind` sockets/tokens, and plugin grant stores use `0o600` permissions; workspace plugins default to disabled until capabilities are explicitly granted.
- **Credentials:** Provider API keys and OAuth tokens are encrypted at rest via macOS Keychain (`safeStorage`) in Electron main and never enter the renderer or web bundle.
- **Human-in-the-loop:** Assistant writes to Brain, calendar edits, computer-use typing/consequential actions, lifecycle `gate` hooks, and multi-CLI orchestration runs require explicit user approval.

## Performance Budgets

Checked on every build via `npm run budget`:

- **Login shell:** ≤ 150 kB gz (Firestore is loaded lazily only after authentication resolves)
- **App core:** ≤ 340 kB gz
- **Each lazy route:** ≤ 70 kB gz
