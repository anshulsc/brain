# Contributing to Brain

Thank you for your interest in contributing to Brain!

## Local Setup

1. Install **Node.js 22.12+** and dependencies:
   ```bash
   npm install
   ```
2. Launch a pre-seeded local workspace (requires Firebase CLI):
   ```bash
   npm run demo
   ```
   Sign in with `demo` / `password`.

## Architecture & Module Rules

ESLint enforces our architectural boundaries automatically:

- **Firebase boundary:** Only `src/core/data/**` and `src/types/**` may import `firebase/*`. Components and features read/write via `src/core/data/queries` and `src/core/data/mutations`.
- **Renderer isolation:** Renderer code under `src/` must never import `desktop/` internals directly. Share contracts through `shared/ipc/` (`@shared/ipc/*`).
- **Pure shared contracts:** `shared/` must have zero imports from Electron, Node, Firebase, or React.
- **Zod tree-shaking:** Use named imports from `zod` (never `import { z }`).
- **Strict TypeScript:** No `any`, `exactOptionalPropertyTypes` enabled, `erasableSyntaxOnly` enabled.
- **Security:** Never use `dangerouslySetInnerHTML`, `window.confirm`, `window.alert`, or unvalidated IPC channels.

Some comments cite `DATAMODEL.md`, `DESIGN.md` or an ADR by number. Those are working notes that are not in this repository; the current description is in [docs/architecture.md](docs/architecture.md).

## Before Opening a Pull Request

Run the full check suite:

```bash
npm run check
```

This runs `typecheck`, `lint`, `vitest`, `vite build`, and `budget` (login shell ≤ 150 kB gz, app core ≤ 340 kB gz, lazy routes ≤ 70 kB gz).

If your change touches:
- `firestore.rules` or `firestore.indexes.json` → also run `npm run test:rules`.
- `desktop/`, `shared/ipc/`, or `native/` → also run `npm run build:mac` (and `npm run dist:mac && npm run smoke:mac` on macOS).
- `src/app/featureRegistry.ts` or `src/core/utils/keymap.ts` → update `docs/shortcuts.md` (enforced by `keymap.test.ts`).

## Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`).
