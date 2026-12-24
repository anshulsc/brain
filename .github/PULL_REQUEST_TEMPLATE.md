## Summary
<!-- Describe what this PR changes and why. -->

## Verification
- [ ] `npm run check` passes (typecheck, lint, tests, build, bundle budgets)
- [ ] If `firestore.rules` changed: `npm run test:rules` passes
- [ ] If `desktop/`, `shared/ipc/`, or `native/` changed: `npm run build:mac && npm run dist:mac && npm run smoke:mac` passes
- [ ] If shortcuts changed: updated `docs/shortcuts.md`
- [ ] No hardcoded secrets, personal UIDs, or literal hex colors outside `src/styles/tokens.css`
