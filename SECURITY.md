# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Brain, please report it privately via GitHub Security Advisories instead of opening a public issue. Include:

- A clear description of the vulnerability and potential impact
- Minimal steps to reproduce
- Affected component (`web`, `firestore.rules`, `desktop/main`, `desktop/preload`, `native/`)

## Security Architecture & Trust Boundaries

Brain enforces strict defense-in-depth boundaries:

1. **Firestore Rules (`firestore.rules`)** are the sole authorization layer for cloud data. Client-side role checks (`isOwner()`) drive UI visibility only and never grant access.
2. **Electron Renderer Isolation (`desktop/main/window.ts`, `desktop/preload/preload.cts`):**
   - `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`
   - Packaged assets are served exclusively from the custom `brain://app` origin with strict CSP headers; external URLs open in the system browser after scheme validation (`desktop/main/security.ts`).
   - All IPC channels are narrowly allowlisted and validate sender origin (`fromApp(event)`) and payload shape in the main process.
3. **Secrets & Provider Keys:**
   - AI provider API keys and OAuth tokens stay strictly in Electron main, encrypted with macOS Keychain via `safeStorage`. Keys never enter the renderer bundle or Firestore.
4. **Approval-Gated Mutations & Scoped Automation:**
   - Assistant writes to Brain, calendar edits, and local multi-CLI orchestration runs require explicit user approval.
   - Native Swift helpers (`native/`) expose scoped accessibility/EventKit/PDFKit operations only — never arbitrary shell execution.
