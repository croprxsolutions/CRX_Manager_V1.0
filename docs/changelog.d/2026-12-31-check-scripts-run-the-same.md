## 2026-12-31 - Safety check scripts share one start rule

- `check-taha-branch-push.mjs`, `prepush-needs-build.mjs`, `check-staged-smoke-chains.mjs`, `check-migration-hard-rules.mjs` and `check-migration-drift.mjs` (all under `scripts/`) now ask Node whether they are the command, as the private-file scan already does.
- `scripts/check-supplier-pricing-phase3-private-artifacts.mjs` reads Git objects as they are stored.
- The rules, limits and exemptions of every check are unchanged.
- New test: `scripts/check-scripts-as-commands.test.mjs`, in `npm run test:agent-workflows`.
