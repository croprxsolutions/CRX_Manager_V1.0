## 2026-11-29 - Map files no longer count as money code by a word in their name

- `isMoneyPath` (`.claude/hooks/codex-bot-review-lib.mjs`) now answers "not money" for files under
  `src/components/map/` before the money-word match. PR #2703 (a map engine swap) needed Sol only because
  `src/components/map/mapCredits.ts`, the map's copyright line, contains "credit".
- Only the word match changed. Every listed path in `docs/reference/sol-required-paths.md`, the database
  (`supabase/`) and money words everywhere else in `src/` still need Sol. Sol classifier and Luna share this one
  function, so both follow the change.
- Not changed: Taha's lane block (`taha-lane-lib.mjs`) has its own word list and still treats `mapCredits.ts`
  as his lane.
- Proof: `.claude/hooks/sol-risk-lib.test.mjs` adds map paths (off) and `src/components/statements/creditX.ts`,
  `src/lib/mapCredits.ts`, `src/components/mapping/creditMap.ts` (still on). It failed before the fix and passes after.
- Approved by Mason in session, 2026-11-29.
