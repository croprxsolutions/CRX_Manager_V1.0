## 2026-11-29 - "credit" in a map file name no longer makes it money code

- `isMoneyPath` (`.claude/hooks/codex-bot-review-lib.mjs`) leaves the stem "credit" out of the money-word match for
  files under `src/components/map/`. PR #2703 (a map engine swap) needed Sol only because
  `src/components/map/mapCredits.ts`, the map's copyright line, contains "credit".
- Only that one word, only in that folder (narrowed after Luna round 1: a whole-folder skip would let a future
  `map/fieldCostLayer.ts` or `map/invoiceStops.tsx` bypass Sol). Every other money word in map files, every listed
  path in `docs/reference/sol-required-paths.md`, the database (`supabase/`) and money words elsewhere in `src/`
  still need Sol. The Sol classifier and Luna share this one function, so both follow the change.
- Not changed: Taha's lane block (`taha-lane-lib.mjs`) has its own word list and still treats `mapCredits.ts`
  as his lane.
- Proof: `.claude/hooks/sol-risk-lib.test.mjs` adds map credit paths (off) and map cost/invoice/price paths,
  `src/components/statements/creditX.ts`, `src/lib/mapCredits.ts`, `src/components/mapping/creditMap.ts` (still on).
  It fails before the fix and passes after.
- Approved by Mason in session, 2026-11-29.
