**APPLIED LIVE 2026-12-10 05:19:57 UTC (11:19 PM Central, 2026-12-09)**, ledger version `20261210051957` carrying name `20270418140000_rate_check_size_label_max` (release v0.3.0, #3314, row 35 of 49; read-back 2026-12-10: 49 ledger rows, names equal the release files in stamp order). `20270418140000_rate_check_size_label_max.sql` (SQL sha256: `4d8d2a6905e517d89baa55fe9bd9538671ec6cf7e6247827a273e3d29008ba5f`) makes Rate Review and the switch to an approved rate check the label maximum saved on each product size as well as the EPA registry.

## Behavior contract

- The EPA registry side keeps today's parent-wide rule: `_product_rate_epa_numbers` gathers every number linked to the group (parent, any member size including inactive ones, brands, legacy brands), each must have a comparable maximum, and each applies to every size. Mapping registrations to individual sizes is not part of this change (follow-up decision).
- Product Setup saves `products.max_label_rate` and `products.max_label_rate_unit`. The field application screen reads those same columns and only lists active products. The rate check follows `product_parent_members` and uses the saved maxima of all its sizes (active and inactive; only active sizes count toward coverage). Nonpositive size maxima are treated as absent. The saved unit is free text; invisible pasted characters are folded with `unit_fold_invisible` first, as Product Setup and the field app do. The parser checks whether it can compare the unit and basis, while the saved maximum's accuracy against the label is unverified.
- Compare the maxima on the same basis using the existing rate-unit factors. The lowest comparable maximum controls. When at least one size maximum is comparable, an above-limit result lists only the strictest maximum. EPA registry gaps (a missing registration, a registration with no maximum, no registration at all, or an unseeded registry) are dropped only when every active size has a comparable saved maximum; if any active size has none, it rests on the registry alone, so a registry gap keeps the group `not_checked` and the group never reads `within` on a partial size check. A size maximum whose unit or per-area basis cannot be read or compared with the rate's unit (lb on a liquid, `ton/acre`, `L/acre`, `fl oz/hectare`) is listed under `above` with `why: max_unit_not_comparable`, after any exceeded maximum, and needs an over-label reason; the messages and screens name that size (Mason, 2026-12-06, "2428-unit A"). A readable size maximum on another basis (for example per 100 gal against a per-acre rate) and an EPA maximum that cannot be compared stay `not_checked`, and the action can proceed (Mason, 2026-11-24). An inactive size's maximum is checked exactly like an active size's, because the switch copies the rate to it and reactivating it does not recheck (Sol r5, r6); only active sizes count toward coverage. A confirmed exceedance requires a reason.
- Rate Review continues to check the highest value in the draft. The switch continues to check the approved default's recommended value. Both keep the existing authorization and their existing action, retry and price logic. The switch still compares the current check with the preview before writing. Its over-label reason uses the same boundary trimming as Rate Review.
- A previously approved rate can now fail the Rate Review outcome re-check if a size maximum puts it over the limit and it has no saved reason. Reopen the rate and save it with a reason, or lower it, then reapprove it and reconfirm the outcome. A switch to an above-limit approved default requires the switch's own reason.

Claude can prove both action paths in the local Docker database with `node scripts/smoke/prove-rate-check-size-label-max-real-schema.mjs`. Success prints `RATE_CHECK_SIZE_LABEL_MAX_PROOF_PASS (31 cases)`.

## Proof cases

Each table case runs Rate Review preview and commit, then the switch preview and commit, as a signed-in admin; PreviouslyApproved runs the outcome re-check, a switch preview, and the reopen, save and reapprove repair.

- When a size maximum is stricter than the registry, or the only maximum, then the draft needs a reason and the refusal names the product size (SizeOnly, SizeStricter, StrictestSizeWins).
- When the registry maximum is stricter, then the refusal names the EPA number (EpaOnly, EpaStricter).
- When a size maximum's unit or basis cannot be read or compared (lb on a liquid, dry oz on fl oz, L/acre, fl oz/hectare), then the result is `above` naming that size, and Rate Review and the switch need a reason (Incompatible, IncompatibleWithEpa, DryOuncesOnLiquid, LitreNotComparable, UnknownAreaUnit, LitrePer100Gal; Mason 2026-12-06 "2428-unit A"). A comparable registry maximum the rate exceeds comes first, the size second (IncompatibleSizeEpaAbove).
- When a readable size maximum is on another basis (qt/100 gal against a per-acre rate), then the result stays `not_checked` and no reason is needed (OtherBasisReadable; Mason 2026-11-24).
- When every active size has a comparable maximum and the rate is at or below each, then a registry gap does not stop `within` (EqualSizeMissingEpaMax, InactiveSizeWithin, AllSizesCoverEpaGap).
- When only some active sizes have a maximum, then the group reads `not_checked` if the parent has no registration, its number is not in the registry, or the registry has no maximum (PartialSizesNoEpa, PartialSizesEpaUnregistered, PartialSizesEpaNoMax), `within` only if the registry covers the rest (PartialSizesEpaCovers), and `above` if a checked size is exceeded (PartialSizesAbove).
- When a size maximum is zero or negative, then it is ignored (ZeroMaxIgnored, NegativeMaxIgnored).
- When an inactive size's comparable maximum is below the rate, then the result is `above` naming that size and a reason is needed (InactiveSizeStricter); an inactive size whose maximum cannot be compared needs a reason too (InactiveUnreadable); an inactive size within its maximum leaves the group `within` (InactiveSizeWithin).
- When the draft's high value is above a size maximum but its recommended value is not, then Rate Review needs a reason and the switch does not (HighAboveRecommendedWithin).
- When a size maximum is tightened between the switch preview and commit, then the commit refuses as stale (SizeOnly).
- When a rate approved before this change is now over a size maximum with no reason, then the outcome re-check refuses without changing anything until it is reopened, saved with a reason and reapproved; the switch itself can proceed on its own reason (PreviouslyApproved).
- When a sales rep calls the preview, then it is refused (`ADMIN_REQUIRED`); function signatures, owners, grants and security settings are unchanged.

## Before applying live

Run this read-only query against the pre-migration definitions. It counts approved rates and distinct parents whose current check is `within` or `not_checked` and whose highest Rate Review value or recommended switch value exceeds a comparable size maximum (active or inactive). The switch columns cover approved quoting defaults on active parents. These are label-check counts, regardless of any saved reason or other prerequisites for the action. A second query below counts approved rates on active parents that have an active size whose saved maximum cannot be compared; those also need a reason after the apply.

```sql
BEGIN READ ONLY;

WITH approved_values AS (
  SELECT r.id AS rate_id, r.parent_id, r.source, r.basis, r.unit, r.basis_confirmed,
         r.over_label_reason, u.kind, u.factor, check_input.path, check_input.low,
         r.recommended, check_input.high
    FROM public.product_rates r
    JOIN public.product_parents pp ON pp.id = r.parent_id
    JOIN public.product_rate_units u ON u.code = r.unit
    CROSS JOIN LATERAL (VALUES
      ('rate_review', r.low, r.high, true),
      ('switch', NULL::numeric, NULL::numeric, pp.is_active AND r.is_quoting_default)
    ) AS check_input(path, low, high, included)
   WHERE r.status = 'approved' AND r.source = 'house_standard'
     AND r.basis_confirmed AND r.basis <> 'per_unit' AND check_input.included
), flips AS (
  SELECT r.rate_id, r.parent_id, r.path
    FROM approved_values r
   WHERE EXISTS (
     SELECT 1
       FROM public.product_parent_members m
       JOIN public.products p ON p.id = m.product_id
       CROSS JOIN LATERAL (SELECT public._product_rate_max_unit(public.unit_fold_invisible(p.max_label_rate_unit), r.kind) AS parsed) max_unit
       JOIN public.product_rate_units u ON u.code = max_unit.parsed->>'unit'
      WHERE m.parent_id = r.parent_id
        AND p.max_label_rate > 0 AND p.max_label_rate < 'Infinity'::numeric
        AND max_unit.parsed->>'basis' = r.basis
        AND greatest(r.low, r.recommended, r.high) * r.factor > p.max_label_rate * u.factor
   )
     AND public._product_rate_check_values(r.parent_id, r.source, r.basis, r.unit,
       r.low, r.recommended, r.high, r.basis_confirmed,
       CASE WHEN r.path = 'rate_review' THEN r.over_label_reason END)->>'status' IN ('within', 'not_checked')
)
SELECT count(*) FILTER (WHERE path = 'rate_review') AS rate_review_rates,
       count(DISTINCT parent_id) FILTER (WHERE path = 'rate_review') AS rate_review_parents,
       count(*) FILTER (WHERE path = 'switch') AS switch_rates,
       count(DISTINCT parent_id) FILTER (WHERE path = 'switch') AS switch_parents
  FROM flips;

COMMIT;
```

```sql
BEGIN READ ONLY;
SELECT count(DISTINCT r.id) AS approved_rates, count(DISTINCT r.parent_id) AS parents
  FROM public.product_rates r
  JOIN public.product_parents pp ON pp.id = r.parent_id AND pp.is_active
  JOIN public.product_rate_units u ON u.code = r.unit
  JOIN public.product_parent_members m ON m.parent_id = r.parent_id
  JOIN public.products p ON p.id = m.product_id
  CROSS JOIN LATERAL (SELECT public._product_rate_max_unit(public.unit_fold_invisible(p.max_label_rate_unit), u.kind) AS parsed) mu
 WHERE r.status = 'approved' AND r.source = 'house_standard' AND r.basis_confirmed AND r.basis <> 'per_unit'
   AND p.max_label_rate > 0 AND p.max_label_rate < 'Infinity'::numeric
   AND (mu.parsed->>'basis' IS NULL
        OR NOT EXISTS (SELECT 1 FROM public.product_rate_units x WHERE x.code = mu.parsed->>'unit'));
COMMIT;
```

Rollback restores the shared check and the three callers' prior definitions from `20261229110000_product_rates_draft.sql`, `20270120100000_priority_integrity_followups.sql`, `20270206100000_rate_review_parent_changed_warning.sql` and `20270301200000_rate_switch_recheck.sql`. The migration itself writes no rows.
