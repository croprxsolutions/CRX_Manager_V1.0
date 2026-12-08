## 2026-12-08 - guard-file PRs wait for Taha's Approve, no override

- Both merge gates (`pr-merge-guard.mjs` and the Codex `production-action-guard.mjs`, through `tahaLaneGate`) now refuse a staging merge of a PR touching `.claude/hooks/`, `.codex/hooks/`, `.husky/`, `.github/workflows/`, `.claude/settings.json`, `.codex/hooks.json` or the lane block's own wiring, unless Taha's Approve is on the exact head. Mason's `taha override` does not unlock it, and no code is issued.
- The block's own wiring is never merged by an agent; Taha or Mason merges it by hand. An unreadable or cut-short file list has no override either.
- Quote, booking and billing PRs with no guard file behave as before (carry-over and override included).
- `pr-readiness` prints the new state. Tests: `taha-lane-lib.test.mjs`.
