## 2026-12-24 - The three slow agent-tooling test files finish sooner

- `luna-review.test.mjs` and `write-codex-push-proof.test.mjs` each run their independent blocks in five parts side by side (`scripts/lib/test-parts.mjs`, tested by `test-parts.test.mjs`, which `test-temp-dir.test.mjs` in `test:correction-guards` imports). A block with no `if (part(n))` runs in every part, so a new block cannot be skipped by leaving the number off.
- `prepush-needs-build.test.mjs` runs its pre-push hook cases four at a time instead of one after another.
- No assertion was added to, removed from or changed in those three files.
