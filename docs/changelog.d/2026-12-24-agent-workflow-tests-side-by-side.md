## 2026-12-24 - Agent-workflow tests run side by side on a developer computer

- `npm run test:agent-workflows` now runs its suites four at once through `scripts/run-correction-guards.mjs` instead of one after another. The suite list moved, unchanged apart from order (slow ones first), to the `test:agent-workflows:suites` script in `package.json`.
- CI keeps one suite at a time. Every suite runs even after one fails, and failed suites are named again at the end.
