---
## 2026-11-29 - "credit" in a map file name is not a money word (PR #2758)

**Decision (Mason, in session, 2026-11-29: "do item 1 in fresh session"):** a file under `src/components/map/` no
longer needs Sol just because its name carries the money word "credit", after `mapCredits.ts` (the map's copyright
line) pulled the map engine swap #2703 into Sol. Every other money word in map files, listed paths in
`docs/reference/sol-required-paths.md`, the database and money words elsewhere in `src/` still need Sol.

**Enforcement:** `isMoneyPath` in `.claude/hooks/codex-bot-review-lib.mjs`, proven by
`.claude/hooks/sol-risk-lib.test.mjs` (fails before the change, passes after).
