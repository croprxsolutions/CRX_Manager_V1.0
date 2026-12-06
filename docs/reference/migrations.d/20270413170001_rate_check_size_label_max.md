**LOCAL CANDIDATE — NOT APPLIED.** `20270413170001_rate_check_size_label_max.sql` (SQL sha256: `966950266dea9b2252b556f437272cafad12c1fa5522e2d374e3474d5ed83f45`) makes Rate Review and the switch to an approved rate check the label maximum saved on each active product size as well as the EPA registry.

## Behavior contract

- Product Setup saves `products.max_label_rate` and `products.max_label_rate_unit`. The field application screen reads those same columns and only lists active products. The rate check follows `product_parent_members` and uses the saved maxima of active sizes. Nonpositive size maxima are treated as absent. The saved unit is free text. The parser checks whether it can compare the unit and basis, while the saved maximum's accuracy against the label is unverified.
- Compare the maxima on the same basis using the existing rate-unit factors. The lowest comparable maximum controls. When at least one size maximum is comparable, an above-limit result lists only the strictest maximum and omits EPA registry gaps (a missing registration or a registration with no maximum). An incompatible unit or basis is recorded as unchecked. A confirmed exceedance requires a reason. Otherwise an incompatible recorded maximum leaves the result `not_checked`, and the action can proceed.
- Rate Review continues to check the highest value in the draft. The switch continues to check the approved default's recommended value. Both keep the existing authorization and their existing action, retry and price logic. The switch still compares the current check with the preview before writing. Its over-label reason uses the same boundary trimming as Rate Review.
- A previously approved rate can now fail the Rate Review outcome re-check if a size maximum puts it over the limit and it has no saved reason. Reopen the rate and save it with a reason, or lower it, then reapprove it and reconfirm the outcome. A switch to an above-limit approved default requires the switch's own reason.

Claude can prove both action paths in the local Docker database with `node scripts/smoke/prove-rate-check-size-label-max-real-schema.mjs`. Success prints `RATE_CHECK_SIZE_LABEL_MAX_PROOF_PASS (13 cases)`.

## Before applying live

Run this read-only query against the pre-migration definitions. It counts approved rates and distinct parents whose current check is `within` or `not_checked` and whose highest Rate Review value or recommended switch value exceeds a comparable active size maximum. The switch columns cover approved quoting defaults on active parents. These are label-check counts, regardless of any saved reason or other prerequisites for the action.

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
       CROSS JOIN LATERAL (SELECT public._product_rate_max_unit(p.max_label_rate_unit, r.kind) AS parsed) max_unit
       JOIN public.product_rate_units u ON u.code = max_unit.parsed->>'unit'
      WHERE m.parent_id = r.parent_id AND p.is_active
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

Rollback restores the shared check and the three callers' prior definitions from `20261229110000_product_rates_draft.sql`, `20270120100000_priority_integrity_followups.sql`, `20270206100000_rate_review_parent_changed_warning.sql` and `20270301200000_rate_switch_recheck.sql`. The migration itself writes no rows.
