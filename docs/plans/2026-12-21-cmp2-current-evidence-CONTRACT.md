# Brand vs Generic: only current EPA evidence supports a price

Read at `60a3ec7698`. Issues #4068, #3989, #3984, #4070, #4167. The page is not turned on for staff yet.

## Outcome and authority

A comparison must not show a price, build or match that rests on a registration EPA has cancelled, and must not trust printed digits read from a label EPA has since replaced. Read rules only. No table, index, stored row, permission, signature, entry point or screen changes.

Facts, from the newest definition of each function:

- `_cmp_epa_check` (20270429040000) never reads `epa_registrations.registration_status` or the lookup's `is_cancelled`, so an earlier committed proposal keeps a cancelled registration eligible in both readers (`get_brand_vs_generic` and `_v2`). `_cmp_label_dependency` (20270429160000) already refuses a registry `cancelled`, but not a lookup that says so.
- A lookup never writes the registry status (`_epa_proposal_items`, "Status is never written"). EPA's answer therefore often exists only in `epa_chemistry_proposals.epa_input->'label'->'is_cancelled'`. `_epa_lookup_shape_error` refuses an answer where that is not true or false.
- `_cmp_row` and `_cmp_row_v2` price the brand itself even when its evidence has a problem. Every price and cost in both readers goes through `_cmp_price_for_size`.
- `_cmp_precision_current` compares the admin's check with the registry only. A newer lookup that reports another label document leaves it current.
- `_cmp_impact_v2(p, false)` drops a saved copy whose size has moved into the brand's own family, while the older list still shows it. The newest `set_cmp_generic_parent` (20270429160000) compares against `_cmp_impact_v2`, so it always answers `CMP_IMPACT_CHANGED`.
- A family becomes inactive only when its last size leaves (20261201110000), and no function reactivates one. A size that returns gets a new `cmp_verify_after`. Old evidence cannot revive that way, so only a test is needed.
- Live read 2026-12-21: 271 of 274 looked-up registrations have an EPA label date our registry has not reached (most have none), and no strength has checked digits yet. A blanket "newer label" notice would show on nearly every row.

Established decisions: exact normalized matches stay available after a label change and close matches need a fresh check (2026-12-14, Registration history); unrelated verified sizes stay available (2026-12-14, Package moves); timeouts and non-transfer failures alone do not expire evidence (2026-12-15).

## Rules

1. **Cancelled.** A registration is cancelled for comparisons when the registry says `cancelled`, or when any EPA answer, requested from any family, says so and no answer whose status is Active was requested after that one was recorded. Answers can arrive out of order, so overlapping ones stay cancelled. `_cmp_epa_check` then answers `EPA registration cancelled: current label evidence required`, which removes the size from generics, references, copies, swaps, manual reviews and builds in both readers.
2. **No price from it.** `_cmp_price_for_size` returns no amount, no price date and the reason `EPA registration cancelled` for that size, price and cost alike, including the brand's own. It reads the size's current family, not the family a saved choice was picked in.
3. **Recovery** removes only the cancellation. Every other check runs again, and a manual review needs a new review because its dependency list includes every EPA answer. A registry `cancelled` clears only when an admin changes the registry. Nothing saved is changed or replaced.
4. **Replaced label.** Printed digits stop being current when any EPA answer reports:
   - a date later than the registry's. Settled only when the registry reaches that date. An older or label-less later answer does not settle it.
   - another link, when no date shows ours is newer. Settled when the registry takes that link, or by a later answer naming ours.
   - a date without a link, when the registry has no date.
   An older date, no link, or our own link never counts. Close matches then need a fresh check of the digits. Exact matches stay. A new manual review of a replaced label supports exact matches only.
5. **Notice.** The figures stay and the row asks for a label check when a later lookup found no match (cleared by an answer asked for after that lookup was recorded, not by a timeout; overlapping lookups keep the notice, as in rule 1), or when the size's saved digits are not checked against the current label (until they are checked again, not only until the registry takes the new label). Only one notice shows, no match first. A manually reviewed size keeps its "Manually verified" line and does not show either notice; that page is not shipped. A strength conflict already asks for that check, so it is not repeated. Both roles see it. It names the product and no source, admin or link.
6. **Moved copy.** `_cmp_impact_v2(p, false)` keeps a copy whose size now sits in family `p`. A copy where `p` is only the brand is still left out.

Sizes with another registration are unaffected. The sales rep result gains no cost, profit, date or evidence field.

**Rollout.** Same signatures and JSON shape, so the deployed page and the unreleased manual-label page both keep working. Needs 20270429160000 first; preflight pins every replaced body. Apply it straight after that one, before anyone saves a manual review, because a review saved between the two would keep its digits. The reverse script restores the previous bodies, which can price a cancelled registration again, so it also closes both readers to every role.

## Proof cases (local throwaway database, real callers, invented products)

- When the registry, or only an EPA answer to another family, marks a copy's, a reference's or the brand's registration cancelled, then both readers withhold exactly what rests on it for admin and rep, and unrelated products and other sides keep exact figures.
- When answers overlap, or the registry says cancelled and EPA says active, still withheld. When a later active answer arrives, or the registry is corrected, the exact figures return.
- When two sizes of one family have their own registrations and one is cancelled, only that size is withheld.
- When a copy is cancelled, its saved choice stays and shows invalid, and picking it again is refused.
- When a manual review exists and a cancellation arrives, the review stops counting and a new one is refused.
- When a label is replaced (sixteen date and link histories), close matches stop and exact matches stay; accepting the label and rechecking the digits restores them.
- When a later lookup finds no match, prices stay and the notice shows; after a timeout, no notice.
- When a picked copy moves into the brand's own family, both generic switches accept their own fresh preview.
- When a size leaves a family and returns, its old evidence is refused until a fresh check.
- Office staff and sales reps are refused by the review list, preview and save; no helper is callable by an app role.

## Challenge (Astra, 2026-12-21, 70 findings)

- **Adopted:** 2, 4, 7, 9, 10, 11, 12, 14, 15, 16, 19, 20, 35, 36, 37, 40, 41, 45, 46, 47, 48, 53, 55, 56, 63, 66, 67, 68, 70. Each changed or pinned a rule or a proof case above. 2 and 4: an answer counts once it is recorded with a proposal, whatever an admin then decides about its chemistry.
- **Refuted from code:** 1 (the answer's status is always true or false), 52 (the newest switch does use `_cmp_impact_v2`), 17, 43, 44, 65 (the packet left those definitions out; both readers, roles and grants are in the proof), 57, 58, 59 (all 458 live answers read cleanly, and the version and membership rules are unchanged).
- **Existing behavior, kept:** 5, 8, 18, 21, 22, 23, 24, 25, 27, 28, 29, 30, 31, 32, 33, 34, 38, 49, 50, 51, 54, 62, 64. The page already withholds on any evidence problem, and these change neither which price is shown nor what is saved. 5: a size whose own number differs from its family's already gets no match or build; its own price follows its own number. 8: distributor numbers stay separate, as everywhere else. 30: a refused build keeps its named rows without any amount. 49 and 50: a save that crosses a cancellation is kept but shows invalid on the next read.
- **Resolved by a smaller design:** 13 (a dated answer without a link still needs a fresh check of the digits), 26 (the dependency format is unchanged), 60, 61 (no index: the proof times the helper with 5,000 lookups on file), 69 (same migration, own proof case).
- **Screens (39):** both result shapes are unchanged, and the deployed page is checked in the local walkthrough.
- **For Mason:** 6 is below. 3: a registry status an admin sets back to `unknown` is treated as not cancelled, as the rest of the app does.

## Open business decisions

1. The app deliberately lets staff sell cancelled products ("Selling is not blocked"). Should the comparison show the brand's own price for one, with a warning, instead of hiding it? Built as hidden, following #4068. Recommendation: keep hidden, because the comparison's per-acre rate comes from a label that is no longer current. Selling, quoting and Product Master are untouched either way.
