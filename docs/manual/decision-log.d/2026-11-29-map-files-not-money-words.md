---
## 2026-11-29 - Map files are not money code by a word in their name

**Decision (Mason, in session, 2026-11-29: "do item 1 in fresh session"):** a file under `src/components/map/` no
longer needs Sol just because its name carries a money word (`MONEY_PATH_WORDS`), after `mapCredits.ts` (the map's
copyright line) pulled the map engine swap #2703 into Sol. Listed paths in `docs/reference/sol-required-paths.md`,
the database and money words elsewhere in `src/` still need Sol.

**Enforcement:** `isMoneyPath` in `.claude/hooks/codex-bot-review-lib.mjs`, proven by
`.claude/hooks/sol-risk-lib.test.mjs` (fails before the change, passes after).
