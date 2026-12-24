# AGENTS.md — Contributor & AI Agent Operating Guide

Concise architectural and engineering rules for human contributors and AI coding agents working in Brain.

## Stack & Layout

React 19, strict TypeScript, Vite, Tailwind v4, React Router (hash routing), Firebase Auth/Firestore, TanStack Query, Zustand (UI state only), Zod v4, Vitest, and Electron + Swift helpers on macOS.

- `shared/ipc/`: Pure TypeScript IPC channel constants and typed bridge interfaces shared across Electron main, preload, and renderer. Zero Node, Electron, DOM, or Firebase imports.
- `src/app/`: Declarative feature & route registry (`featureRegistry.ts`).
- `src/core/data/`: Explicit Firebase SDK boundary (`firebase.ts`, `firestore.ts`, `schema.ts`, `queries/`, `mutations/`).
- `src/core/domain/`: Pure testable domain logic (`graph`, `garden`, `review`, `morning`, `search`, `sharing`, `events`, `todos`, `links`).
- `src/core/state/`: Zustand UI-only stores (`ui`, `session`, `theme`, `toast`, `overlayStack`, `navigation`, `sync`).
- `src/core/desktop/`: Thin renderer bridges consuming `@shared/ipc/*`.
- `src/core/utils/`: Pure utilities (`cx`, `dates`, `csv`, `text`, `log`, `keymap`).
- `src/features/`: Feature-owned vertical slices (`agents/{studio,chat,cli,editor,dag}`, `assistant/`, `notebook/`, `nodes/`, `graph/`, `calendar/`, `handsfree/`, etc.).
- `src/components/`: Design-system primitives (`ui/`), icons, and pure-React `Markdown` renderer (`markdown/`).
- `src/routes/`: Thin lazy-loaded route entrypoints (default exports).
- `desktop/main/`: Electron lifecycle, window management, menu, CSP, `brain-visual://` protocol, and security.
- `desktop/preload/`: Sandboxed `contextBridge` preload (`preload.cts`).
- `desktop/services/`: Isolated main-process services (`ai/`, `orchestration/`, `mcp/`, `vault/`, `pty/`, `preview/`, `automations/`, `lsp/`, `daemon/`, `plugins/`, `calendar/`, `widgets/`, `computer/`, `handsfree/`).
- `native/`: Scoped macOS Swift helpers (`computer-helper/`, `calendar-helper.swift`, `widgets/`).
- `scripts/`: Build, budget, smoke-test, and zero-dep bundled runtime helpers (`brain-orch-cli.mjs`, `brain-mcp-server.mjs`, `brain-pty-bridge.py`, `braind.mjs`).

## Architectural Invariants

1. **SDK & Process Boundaries (ESLint-enforced):**
   - Only `src/core/data/**` and `src/types/**` may import `firebase/*`.
   - `src/` must never import `desktop/` internals; share contracts via `shared/ipc/`.
   - `desktop/` must never import `src/` or `firebase/*`.
   - `shared/` must remain pure TypeScript.
2. **Validation & Data Integrity:**
   - Validate Firestore reads with Zod (`src/core/data/schema.ts`); log and skip malformed docs rather than crashing views.
   - Use named imports from `zod` (never `import { z }`).
   - Archive by default; hard deletes require explicit typed confirmation.
   - Keep `firestore.rules` as the real authorization boundary; never rely on client checks for security.
3. **Security & Electron:**
   - Keep `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and `brain://app`.
   - Validate IPC sender origin and arguments on every main-process handler.
   - Never use `dangerouslySetInnerHTML`, `window.confirm`, `window.alert`, or raw `console.log` (use `@/core/utils/log`).
4. **TypeScript & Code Quality:**
   - Strict TypeScript with zero `any`, `exactOptionalPropertyTypes`, and `erasableSyntaxOnly` (no enums or parameter properties).
   - Keep components concise and single-responsibility (~200–350 LOC).
   - Use tokens from `src/styles/tokens.css` rather than literal hex colors (`src/styles/contrast.test.ts` enforces WCAG contrast).

## Verification

Before completing any change:

```bash
npm run check
```

Hard bundle budgets:
- Login shell ≤ 150 kB gz (keep Firestore out of the signed-out graph)
- App core ≤ 340 kB gz
- Each lazy route ≤ 70 kB gz

Additional checks when relevant:
- Security rules changed → `npm run test:rules`
- Desktop/IPC/native changed → `npm run build:mac`, `npm run dist:mac`, `npm run smoke:mac`
- Shortcuts changed → update `docs/shortcuts.md` (checked by `src/core/utils/keymap.test.ts`)
