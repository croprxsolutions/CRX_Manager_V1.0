## 2026-12-31 - Hooks and the other check scripts share one start rule

- Nine agent hooks (seven under `.claude/hooks/`, two under `.codex/hooks/`) and 23 more scripts now ask Node whether they are the command, as the five check scripts already do.
- `.husky/pre-commit` and `.husky/pre-push` read Git objects as they are stored, and before a push only the answer `skip` skips the map, pin, freshness and registry checks. A push also stops when the Edge Function test list cannot be read.
- The rules, limits and exemptions of every guard and check are unchanged.
- Tests: `scripts/check-scripts-as-commands.test.mjs`, `scripts/prepush-needs-build.test.mjs` and `scripts/precommit-deps-first.test.mjs` cover them.
