**APPLIED LIVE 2026-12-10 between 05:19:59 and 05:22:16 UTC (11:19-11:22 PM Central, 2026-12-09)**, ledger name `20270419150000_label_max_unit_guard`, applied in the one-transaction batch of rows 37-41 that ended at ledger version `20261210052217`; this row's own version is not in the apply notes (a read-only `list_migrations` gives it; release v0.3.0, #3314, row 39 of 49; read-back 2026-12-10: 49 ledger rows, names equal the release files in stamp order). `20270419150000_label_max_unit_guard.sql` (LF-normalized SQL sha256: `088c36ecfb64d6a0810b6e24cd9495d5d5cbaad88f1f3415464787c9ebee4d1f`). #3211, follow-up to #2428 / PR #3187 (Mason, 2026-12-06, "Run review 7 + block bad units").

## Behavior contract

- A product size's label maximum (`products.max_label_rate` above zero) may be saved only with a unit the rate check can read: `_product_rate_max_unit(unit_fold_invisible(unit), kind)` must give a recognized basis (per acre, per 100 gal, per cwt seed or per seed unit) and a `product_rate_units` unit for at least one rate kind (volume, weight or each). Litres, hectares, typos and a missing unit are refused with `PRODUCT_LABEL_MAX_UNIT_UNREADABLE`, and the screen shows "Nothing was saved. The maximum label rate unit "…" cannot be read. Use a unit such as …".
- A readable unit of another kind (lb on a liquid) is still allowed. Once #3187 is applied, the rate check asks for an over-label reason for it; before that it reads `not_checked`. This guard covers product-size maxima only; EPA registry maxima are not changed.
- Enforced by a BEFORE INSERT/UPDATE trigger on `products`, so Product Setup, the setup workbook, bulk import and the product RPCs are all covered.
- Existing rows are not changed. The trigger fires only when the maximum or its unit changes, so other edits to a size that already holds an unreadable unit still save, and fixing the unit works. #3187's reason requirement stays for those rows.
- No maximum, or a zero one, needs no unit.
- The two helper functions are SECURITY DEFINER, owned by postgres, `search_path = public, pg_temp`, and not executable by app roles. The migration writes no rows.

## Proof

`node scripts/smoke/prove-label-max-unit-guard-real-schema.mjs` prints `LABEL_MAX_UNIT_GUARD_PROOF_PASS`. It builds the chain before this migration, seeds a size holding `L/acre`, applies the migration, and checks that the row is unchanged; unreadable units (L/acre, fl oz/hectare, ton/acre, a typo, empty, missing, `fl oz/`, L/100 gal) are refused for a signed-in admin; readable spellings (fl oz, floz, Fluid Ounces per acre, a zero-width space inside fl oz, pt, qt, gal, oz, lb, dry oz, g, per 100 gal, each/unit) save; the product-create RPC cannot store an unreadable unit; the legacy row stays editable and can be fixed; and app roles cannot run the helpers.

## Pre-apply read-only query

Lists the existing sizes whose saved label maximum the guard would refuse if re-saved (they are left as they are; fix them in Product Setup):

```sql
BEGIN READ ONLY;
SELECT p.id, p.product_name, p.is_active, p.max_label_rate, p.max_label_rate_unit
  FROM public.products p
 WHERE p.max_label_rate > 0 AND p.max_label_rate < 'Infinity'::numeric
   AND NOT EXISTS (
     SELECT 1
       FROM (SELECT DISTINCT kind FROM public.product_rate_units) k
      CROSS JOIN LATERAL (SELECT public._product_rate_max_unit(public.unit_fold_invisible(p.max_label_rate_unit), k.kind) AS parsed) m
       JOIN public.product_rate_units u ON u.code = m.parsed->>'unit'
      WHERE m.parsed->>'basis' IS NOT NULL)
 ORDER BY p.product_name;
COMMIT;
```

Rollback: `DROP TRIGGER products_label_max_unit_guard ON public.products; DROP FUNCTION public._products_label_max_unit_guard(); DROP FUNCTION public._product_label_max_unit_readable(text);`
