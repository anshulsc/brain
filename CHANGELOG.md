# Changelog

All notable changes to Brain are documented in this file.

## [0.12.0] — New look, calendar and widgets

- Brain can be downloaded: an app built without a Firebase project asks for yours the first time it opens.
- `npm run demo` shows all of its sample items and the links between them. Two items and every link were being skipped.
- New Brain mark across the favicon, installed web app, Mac app, sign-in screen and phone header, replacing the separate network and orb icons. `scripts/gen-icons.mjs` renders every file from one geometry.
- New destination icons whose node lights up on the current page.
- Rebuilt the assistant chat: full-width replies read out at a steady pace, the Brain mark thinking at the foot of the conversation, changes proposed together on one card, and an opening screen that shows what is due and waiting.
- The message box keeps focus after sending, accepts typing during a reply, returns to one line, and keeps its draft when history, settings or the whole panel is closed.
- One motion system across the app: panels, dialogs, toasts and rows leave as well as arrive, highlights slide between tabs, lists close their gaps, sections open to their own height, and theme changes dissolve. Reduced motion turns all of it off.
- Mac widgets: Today as a 24-hour dial, Month, Habits, your Garden and a Morning card, in light and dark. They stay right for a week without opening Brain.
- Redesigned the calendar: events wear their own calendar's colour, trips are one bar across the days, and the grid gets the space the headings used to take. A side panel holds a small month, what is next, and a colour switch for each calendar. Click an empty time to create an event there.
- The weekly plan lies behind the week's events at its real hours, read from slots such as "Focus Block 1 (9-12pm)", instead of piling up as all-day items. A long list of all-day items folds after three rows.
- The weekly plan was shown one day early in the calendar and on the Today screen. Monday's plan is now on Monday.
- Connecting a calendar starts from the main button, with Apple Calendar first.
- One soft light behind every page instead of three coloured patches, and page titles in one solid colour. Empty pages now offer the first thing to add.
- Quitting Brain now quits it. Saving the notebook used to cancel the quit, leaving the app running with no window.
- Apple Calendar can be connected: the app was missing the entitlement macOS needs before it asks for permission.
- Calendar dates: all-day events no longer gain a day when saved or shown, and the Today screen moves on at midnight.
- Calendar edits change only what you changed, so extra alarms, map locations and a Google series' first day survive.
- Google Calendar recovers when its sync token expires, no longer mixes up two date ranges read at once, reads every calendar, and says why sign-in failed.
- Calendar screen: overlapping events sit side by side, the grid opens near the current time and marks it, and clearing a date no longer crashes the page. Errors show in the dialog you are using.

## [0.11.0] — Agent-Native IDE, Stability & Performance

### Agent-native workflows
- Added Spec Studio planning, repository maps, definition/hover navigation, and workspace rules and skills integration.
- Added Git Workbench operations, BugBot review, checkpoint diffs, cost analytics and budgets, and resource hibernation controls.

### Stability and performance
- Remediated process, preview, PTY, audio, listener, timer, parser, database, and shutdown issues found by the 49-finding memory and stability audit.
- Bounded language servers, live output, terminal buffers, PDF caches, assistant history, and Firestore listener lifetimes; added incremental parsing and virtualized high-volume views.
- Added route, pane, editor, graph, and orb recovery boundaries, graph-worker fallback, and packaged smoke-test coverage.

## [0.10.0] — Full Agent IDE & Autonomous Ops (Waves 1–4)

### Wave 4 — Full Agent IDE & Autonomous Operations
- **ACP + Interactive POSIX PTY & Chat ↔ CLI Handoff:** Zero-native-addon POSIX PTY bridge (`scripts/brain-pty-bridge.py`, `PtyManager`, `InteractiveTerminalPane`), 1-click Chat → PTY session handoff, and JSON-RPC 2.0 Agent Client Protocol client (`desktop/services/ai/cli/acp.ts`).
- **Embedded Preview Browser & Design Mode:** Isolated localhost-only Electron `WebContentsView` tab (`PreviewBrowserPane`) with hover/click DOM element grabbing (selector, outerHTML, computed CSS, React component hint, cropped screenshot → agent) plus `brain-orch browser screenshot|eval` worker verification commands.
- **Scheduled Automations & Markdown Bots:** Local 5-field cron scheduler (`AutomationScheduler`, `AutomationsPane`) with human-editable `SOUL.md` & `MEMORY.md` bot files.
- **TypeScript LSP Diagnostics Micro-Sensor:** Persistent per-workspace `tsserver` sidecar powering sub-second gutter diagnostics, collapsible Problems drawer + **Fix with Agent** in `CodeEditorPane`, and post-turn agent telemetry checks.
- **Detached `braind` Daemon & Capability-Gated Plugin SDK:** Detached `0o600` Unix-socket daemon (`scripts/braind.mjs`) and Zod-validated `brain-plugin.json` host requiring explicit per-capability grants.

### Wave 3 — The Brain Moat
- **Brain-as-MCP-Server + Native MCP Client Hub:** Atomic `0o600` local Knowledge Graph/Memory mirror, standalone zero-dep stdio MCP server (`scripts/brain-mcp-server.mjs`, 5 tools + resources), `.mcp.json` discovery/probing, and 1-click `.mcp.json` snippet copy in Debug Inspector.
- **Universal AI Session Vault (SQLite FTS5):** Full-text BM25 search across Brain runs and local `~/.claude`, `~/.codex`, `~/.gemini`, and `~/.kimi-code` transcripts inside `⌘P` (`Files | Vault`).
- **Session Forking & Best-of-N Parallel Race:** Worktree fork transplanting uncommitted/checkpoint state and side-by-side contender bar (`RaceComparisonPanel`) with 1-click **Adopt winner** and reversible undo.
- **Knowledge Graph ↔ Agent Studio & Auto-ADR Flywheel:** Launch an agent directly from any Brain node with synthesized graph-neighbor context, and save sessions back as structured **Decision (ADR)** nodes linked to the originating node.

### Wave 2 — Observability & Ergonomics
- **Lifecycle Hooks Engine:** `.brain/hooks.json` (`PreDispatch`, `PostTurn`, `PreComplete`, `OnGateOpened`, `OnRateLimit`) with `warn`, `gate`, and `deny` actions.
- **Agent Debug & Telemetry Inspector + Context-Window Meter:** Live token/cache fill bar, loaded workspace instructions, preamble preview, and hook trace timeline.
- **Workspace Recipes (`brain.yaml`) & Dev Port Scanner:** Fast worktree `copyFiles`, `symlinkPaths`, `setup`, and `verify` recipes plus active localhost port detection.
- **Rich `#` Context Chips, Drag-to-Prompt & Cross-Agent Compaction/Handoff:** `#file` / `#diff` / `#folder` chips, explorer drag-drop, and one-click structured context compaction across CLIs.
- **Inline Sandboxed Chat Visuals:** Dedicated `brain-visual://` zero-network CSP protocol (`BRAIN_CHAT_SCRATCH_DIR` + `::brain-visual{...}`) for safe interactive charts and diagrams with zero bundle bloat.

### Wave 1 — Bulletproof Harness
- **macOS Seatbelt OS Sandbox:** Dynamic `sandbox-exec` filesystem isolation enforced independently of CLI flags.
- **Per-Turn Git Checkpoints & One-Click Restore:** Hidden-ref workspace snapshots (`refs/brain-checkpoints/*`) with reversible restore and `toastUndo`.
- **Deterministic Verification Retry Loops:** `.brain/verify.json` check-before-done self-healing loop with bounded retry budgets.
- **Line-Level Diff Review Comments → Agent:** Inline hunk annotations batched directly into active agent sessions.

## [0.6.0] — Open-Source Architecture & Restructuring

- Reorganized codebase into strict ESLint-enforced boundaries (`shared/ipc/`, `src/core/{data,domain,state,desktop,utils}`, vertical feature slices, `desktop/{main,preload,services}`).
- Added declarative `featureRegistry.ts`, extensible assistant `toolRegistry.ts`, and `npm run demo` zero-setup local Firebase emulator mode.
- Scrubbed personal configuration and added MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `AGENTS.md`, and GitHub Actions CI.
