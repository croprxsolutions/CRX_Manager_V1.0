# Return unit spelling: behavior contract (2026-12-21)

Known issue: `known-issues.d/2026-12-15-return-unit-case.md` (a billed return line is missing when the unit is capitalized differently).

## Outcome and authority

- **Outcome.** An order line written `Gal` and its posted invoice line written `gal` (or ` gallon `, `GAL`) are the same unit. Today the return source lookup finds no billed lines for that pair, so the return screen shows nothing billed and the credit cannot follow the invoice line.
- **Rule.** Two unit texts are the same unit when they are equal as written, or when the app's existing unit spelling remap (`public._job_cost_unit_key`: lower case, trimmed, invisible characters folded, `gallon`/`gallons`/`gl` to `gal`, `qt`/`quart`, `lb`/`lbs`/`pound`, `fl oz` kept apart from dry `oz`) gives both the same non-empty key. Different units (`gal` and `qt`, `oz` and `fl oz`, `gal` and `ea`) never match. No quantity is ever converted. A rate unit (with a `/` or ending `per acre`) matches only itself as written. The comparison is never NULL: a blank unit matches only a blank unit.
- **Smallest change.** Two new helpers, `public._return_unit_key_20261221(text)` (canonical text) and `public._return_unit_same_20261221(text, text)` (keys equal), executable by no app role, and every exact unit comparison between an invoice line and the order line (or the return line copied from it) in the return and credit path now calls it. No new table, column, lock, timer or flag. No change to who may act, to any grant on an existing function, or to any screen.
- **Why every sibling, not only the lookup.** The credit memo line carries the return line's unit (the order's spelling) while the lot it names is the invoice line (the invoice's spelling). If only the lookup matched, the later checks (pick, price from lines, receive, issue, the two credit-line guards) would still compare the two spellings exactly and refuse or mis-price the credit.
- **Authority and enforcement.** Unchanged. The helper reads no table; every changed function keeps its security mode, search path, grants and idempotency handling (function bodies are re-emitted with only the unit comparisons changed).
- **Screen.** The return screen never shows the lots' unit text (`get_return_line_sources` returns no unit column), so no screen change and no type change.

## State and failure

- **Existing rows.** Production has no invoice lines at all (read only, 2026-12-21); nothing to repair and no row is rewritten. A row whose two spellings are equal as written behaves exactly as before (the new rule is a superset of the old one).
- **Rules that always hold.** Over-credit limits (a lot's billed quantity and cents, the line's remaining amount, the whole order line) are unchanged; they are computed over the lots, and the lots now include the same-unit lines that were being dropped.
- **Rollout.** Database only, compatible with the deployed app (no signature change). The functions are replaced in one migration in one transaction.
- **Timing, undo, history.** Unchanged: same locks, same idempotency keys, same credit memo and cancellation paths.

## Proof cases (local throwaway Docker database, real migrated schema)

1. When the order line says `Gal` and the posted invoice line says `gal`, then before the fix the lookup returns no billed line and after it returns it.
2. When a return of that line is created and credited, then the credit follows the invoice line's price and the credit memo line names that lot (before: priced from the order, no lot).
3. When the credit would exceed what the lot billed (or what is already credited), then it is refused as before.
4. When the invoice line says `qt` (or `ea`) and the order line `Gal`, then no billed line is returned and the return is refused as before.
5. When both spellings are equal as written, then results are identical to before (the split-payer return chain gives the same result; the older return chains no longer run to completion on current staging even before this change).
6. The helper itself: `Gal`/`gal`/` GAL `/`gallons`/`gl` match; `gal`/`qt`, `oz`/`fl oz`, `gal`/`ea`, `gal/ac`/`gal`, `gal per acre`/`gal`, blank/`ea`, `gal`/blank and `NULL`/`ea` do not (and are FALSE, never NULL).
7. When one order line is billed under two spellings at the same cost and a restocked return of all of it is credited, then the cost ceiling does not refuse it (it groups by canonical unit).
8. When both spellings are alike, then the credit is exactly as before.

## Open business decisions

None. (Decision of 2026-12-22, `docs/manual/decision-log.d/2026-12-22-return-unit-case-old-credit-gap.md`: the old-credit units gap in the stored-allocation re-check is pre-existing, out of scope here and logged as issue #4352; this fix goes ahead.) Matching only spellings the app already treats as one unit, and never converting, is the known-issue entry's own scope.
