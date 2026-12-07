# Cost-age dot for reps — behavior contract

Read at `origin/staging` 3239ca406 (2026-12-06).

## 1. Outcome and authority

**Outcome (Mason, 2026-12-06):** whenever staff pick a product (quote, order, invoice and the other product pickers), a small coloured dot with the date of the product's last cost change sits beside it, so a rep knows the price may be out of date. Days since the change: **0–20 green, 21–40 yellow, 41–60 orange, over 60 red; no recorded date = red "No cost date".** (Mason wrote yellow for both 20–40 and 40–60; orange for 40–60 is the agent's reading, flagged to him.)

**Facts:**
- The date is `products.cost_updated_date` (timestamptz). The governed pricing apply sets it only when the cost value changes (`src/lib/costFreshness.ts` header; `supabase/migrations/20260722091359_supplier_pricing_workbook_v2_product_info.sql:1503`).
- The column is unreadable through the Data API for every role, admins included (`20261022101000_cost_columns_admin_only.sql:6,810`). Admins read it only through `get_admin_cost_fields` (newest body `20270117130000_standing_discount_in_order_profit.sql:632`, `require_admin()`).
- Settled decision (Mason 2026-10-15, cited in `20261022101000`): **cost and margin** are admin-only. This change exposes only the **date** the cost changed, never the cost, margin or price. Mason's 2026-12-06 request is the authority for showing reps that date.
- Product rows are readable by any active profile (`products_select` → `is_active_profile()`, `20260727174657:116`).
- Roles: admin, sales_rep, office, driver, applicator, entity_recipient (`20270405130000_m8_office_role.sql:188`).

**Smallest change:**
- One new read-only function `public.get_product_cost_dates(p_product_ids uuid[]) RETURNS jsonb` (`{product_id: 'YYYY-MM-DD' | null}`, the Central calendar date only; unknown ids absent; all-unknown `{}`). Role check runs before any input handling. SECURITY DEFINER (the column privilege is revoked, so an INVOKER function cannot read it), `SET search_path = public, pg_temp`, STABLE.
  - Caller must be an active admin, sales_rep or office profile (`is_admin() OR is_sales_rep() OR is_office()`, which already require an active profile); otherwise it raises. Drivers, applicators and entity recipients get nothing: they do not quote, order or invoice.
  - Product ids are locators only; the function returns nothing but the id and the date. At most 5000 ids (same cap as `get_admin_cost_fields`). Unknown ids are simply absent.
  - EXECUTE revoked from PUBLIC and anon, granted to authenticated.
  - Read-only, so no idempotency key (the rule covers mutating RPCs).
- Screen: `src/lib/costDates.ts` batches the dots rendered in the same moment into one call (chunks of 1000) and caches 10 minutes, per signed-in user (a different user starts empty; a reply that lands after a user switch is not cached). `src/components/products/CostAgeDot.tsx` shows the dot + short date, full date and age in its tooltip and screen-reader text. Placed in the shared `ProductSearchResultRow` (covers the quote builder, invoice, field-app, purchase and inventory pickers with no edit to those screens), the `NewOrder` and `OrderDetail` pickers, and the Products list (reps get a "Cost as of" column; the admin column switches to the same colours).
- If the call fails or the caller is not allowed, the dot is simply not shown. It never blocks picking a product.

**Files:** `supabase/migrations/<new>_product_cost_dates_for_staff.sql`, `src/types/supabase.ts`, `src/lib/costFreshness.ts`, `src/lib/costDates.ts`, `src/components/products/CostAgeDot.tsx`, `src/components/products/ProductSearchResultRow.tsx`, `src/pages/Products.tsx`, `src/pages/NewOrder.tsx`, `src/pages/OrderDetail.tsx`, tests, changelog record.

## 2. State and failure

- Nothing is written. No record changes, no automatic actions.
- Existing rows: products with a null date show red "No cost date" (the stale-cost report already treats null as stale). The age uses Central business dates (`costAsOfDate`, `costAgeDays`).
- Timing: a date already on screen is not refreshed while the picker stays open; the next lookup after 10 minutes reads it again. Acceptable for an advisory hint.
- Failure: a failed read hides the dot (never a false "No cost date"), is reported to Sentry, and is not cached. "No cost date" shows only when the server answered with an explicit null.
- Rollout: the old app never calls the function. The new screens call it; until the migration is applied the call fails, and the dot is hidden.

## 3. Delivery

- PR 1: the migration alone (database first), to `staging`.
- PR 2: the screens, merged after PR 1 is applied. `NewOrder.tsx` and `OrderDetail.tsx` are on Taha's lane list, so PR 2 waits for his Approve (the quote/invoice pickers come through the shared row and are not his files).

## 4. Proof cases

1. When a sales_rep asks for 3 products' dates, then it returns those 3 ids with their dates and no other key. Proof: SQL test as `authenticated` with a sales_rep JWT, local database.
2. When an office user or an admin asks, then the same result. Proof: SQL test.
3. When a driver, applicator, entity_recipient, an inactive rep, or anon calls it, then it is refused. Proof: SQL test as each.
4. When the result is read, then it holds only dates: no `current_cost`, margin or price key anywhere. Proof: SQL test on the jsonb keys.
5. When more than 5000 ids are sent, then it raises. When the array is empty or null, then `{}`.
6. When a product's cost changed 10 / 30 / 50 / 61 days ago, or never, then the dot is green / yellow / orange / red / red "No cost date" (boundaries 20→green, 21→yellow, 40→yellow, 41→orange, 60→orange, 61→red). Proof: unit test on the colour function (from Mason's rule).
7. When a rep opens the quote builder's product search, then each result shows the dot and date. When the function errors, then the results still show with no dot. Proof: browser check on the local stack signed in as a rep.


## Challenge settlement (Astra gpt-6.2-astra high, 2026-12-06, 43 findings)

- **1 receiving stamps an old cost (BLOCKER) — disproved.** The newest `receive_po_items` (`20270311110000`) never writes `cost_updated_date`; the older bodies (`20260327220000:285-299` and successors) wrote it only inside `IF v_new_cost IS DISTINCT FROM v_product.current_cost`.
- **3 other cost writers leave the date behind — disproved for direct edits.** `products.current_cost` has no INSERT/UPDATE grant for any API role (`20261022101000`), so every cost change goes through the governed pricing apply, which stamps the date only when the cost changes (`20260722091359:1503`).
- **2 legacy provenance, 40 business-event proof:** accepted as a limit. The dot reads the same date the admin stale-cost report already trusts; wording says "Cost last changed", not "price checked" (7, accepted).
- **5 future date:** dates are server `now()` converted to the Central day; a device clock behind shows 0 days (green). Accepted, rare.
- **20 time of day:** fixed (date only). **22/23:** proof covers unknown, all-unknown, explicit null, Central-midnight, 5001. **26/27:** fixed (per-user cache; state keyed by product id). **28:** already separated (undefined hides). **31:** rows rendered together are batched by the 0 ms flush. **32:** the admin Products column uses the date already loaded with cost; pickers use the function. **14:** the reps' column has its own condition; protected columns untouched; not sortable. **18:** products are readable by every active profile, so the three allowed roles are a subset; a future narrowing of product reads must revisit this function (comment in the migration). **24/25:** accepted as stated in Timing. **36/37/39:** proof cases 1-5 run as the real caller on the local database before the PR; a staging API check (case 8) runs after the staging apply, before the screen PR merges.
- **38 rollback:** UI — revert the screen PR (the dot disappears). Database — `DROP FUNCTION` (deployed screens hide the dot). Dates already shown cannot be recalled; they reveal no cost.
- **41 shared row:** `ProductSearchResultRow` reaches the quote builder, invoice detail, field-app chemical entry, inventory, purchase-order and receiving pickers; all pass the product row whose `id` is `products.id`. Their suites run in this change.
- **Decisions (8, 10, 11, 16, 19, 29)** go to Mason with recommendations; see Open business decisions.

8. When the migration is applied to staging, then a rep's signed-in call through the API returns dates only, and a driver's is refused. Proof: staging API check.

## Open business decisions

1. 40–60 days: orange. **Settled: Mason, 2026-12-06, "orange is fine for 40-60".**
2. Who sees it: admin, sales reps and office (recommended); drivers, applicators and statement recipients do not.
3. Where: in the product search list while picking a product, and as a "Cost as of" column on the Products list (recommended). Not on lines already added to a quote/order/invoice (could follow later).
4. The admin Stale Costs report keeps its own 90-day default; the dot turns red at 61 days (recommended: leave the report as is).
5. If the dates cannot be loaded, the dot simply does not show (recommended), rather than a "cost dates unavailable" notice.

## Review results (2026-12-06)

- rls-security-reviewer: 0 BLOCKER/HIGH/MED, 3 LOW. Proof gaps L1 (anon case) and L2 (inactive admin, inactive office, signed-in user without a profile) fixed in `product-cost-dates-proof.sql`. L3 (the standing cost-exposure sweep does not watch `cost_updated_date`, so a later loosening of this function's role check would go unflagged): deferred to its own issue.
- migration-drift-reviewer: 0 BLOCKER/HIGH; migrations.d record added; ordering re-checked by the apply script.
- typescript-types-drift-reviewer: no drift; an unknown product id now hides the dot instead of showing "No cost date".
- compliance-reviewer: 0 BLOCKER/HIGH. Visible "(old)" added on orange/red so colour is not the only cue; orphan comment removed. Deferred: the dot on the Products phone layout (`ProductsMobileList`), issue #3162. The sweep gap (rls L3) is issue #3163.
- Local browser check (rep, local stack built from the database change plus the screen branches `ship/cost-age-dot` and `ship/cost-age-dot-orders`; the screens are not in the database PR): Products list, quote product search and New Order product search show the right colour and date for 10/30/50/90-day and undated products; picking a product still works; one batched request returning dates only.
