# Crew product columns: behavior contract

Read at `origin/Dev` c8cb64c490 (2026-12-30). Production checked read-only the same day. Follows
`2026-12-06-crew-customer-columns-CONTRACT.md` (#3142), the same pattern for customer records.

## 1. Outcome and authority

**Business result (Mason, 2026-11-25 "second step" and 2026-12-25):** drivers and applicators see no money. The product record is the
part of that step still open: field crews receive only the product fields field work needs, with no selling price.

**Facts**
- `products_select` (FOR SELECT TO authenticated) is `is_active_profile()`. Every signed-in user is the Postgres role `authenticated`,
  so a column grant cannot differ by app role. Cost and margin columns are already blocked for everyone.
- Selling-price columns: `tier1_price`, `tier2_price`, `tier3_price`, `tier1_price_per_acre`, `tier2_price_per_acre`,
  `tier3_price_per_acre`, `msrp_cents`.
- No field screen shows or uses a selling price. One (Job Detail) loads the full product row for crew without using the prices.
- `product_rate_events` and `product_parent_events` (any active profile reads both; the only screen that does is Product Detail, which crews cannot open) keep per-size values, the per-acre
  prices included. Found by the security review, 2026-12-30.
- `product_change_history` holds no tier price rows; its MSRP rows are already staff-only.

**Design (the `customers_crew` pattern), in two PRs so no phone is ever caught between them:**
- **PR 1 (adds only):** the view, the loader function, every crew screen, and the checks that must notice a missing product. Nobody loses
  a read. Its migration is applied before its app release, because the new screens read the view.
- **PR 2 (the restriction):** the `products` read rule, and the same rule on `product_rate_events` and `product_parent_events`, whose
  stored before and after values are product-record values. PR 2 is merged into `Dev` ahead of that release (Mason, 2026-12-31). On live it is applied only after an app release with PR 1 is live and crews have reloaded.

1. New view `public.products_crew`: owned by `postgres`, `security_barrier`, read-only, explicit columns, no price, no free-text notes:
   `id, product_name, sku, category, manufacturer, container_size, unit_size, container_unit, container_type, inventory_unit,
   product_form, packaging_variant, return_policy, is_full_tote_only, is_active, product_family_id, epa_registration, is_rup,
   signal_word, rei_hours, phi_days, rei_not_applicable, phi_not_applicable, max_label_rate, max_label_rate_unit, rate_per_acre,
   rate_unit, suggested_rate`. Rows: every product, to any active profile (today's rule verbatim) or a role that bypasses RLS.
2. (PR 2) `products_select`, `product_rate_events_select` and `product_parent_events_select` become `is_admin() OR is_office() OR is_sales_rep()`; each already requires an active profile (read live 2026-12-30).
3. `get_loader_worksheet_weights` runs as its caller and joins `products` for the name and form; it joins `products_crew` instead.
4. **A product that cannot be read is never treated as fine:** the restricted-use check reads every requested product and reports
   "could not be run" if one is missing; Mark Delivered, a route stop and bulk receipts stop when a line's product cannot be named;
   Job Detail's label-rate check is unchanged: only admin and sales reps save a job there, and both keep their reads (follow-up).
5. Every crew-reachable screen read moves to the view. Reads that take only view columns move for all roles (same rows, same values).

**Crew-reachable reads** (import graph of the 14 pages a driver or applicator can open in `src/appPages.tsx`):

| Read | Who | Change |
|---|---|---|
| `useBrandCancellations` (EPA number) | driver | view |
| `FieldStop` delivery lines | driver | view |
| `DeliveryDetail` lines, remainders | driver | view |
| `DeliveryDetail` edit order lines | office only | stays |
| `Deliveries` Mark Delivered lines, bulk receipts | driver | view |
| `manualDeliveryConfirmation` | office; shared | view |
| `rupCompliance` | driver, office | view |
| `mixerTabletApi` product picker | applicator | view |
| `applicatorSheetPrintData` safety sheet | applicator | view |
| `chemicalApplicationReportFetch` crew lines and labels | applicator | view |
| `loaderWorksheetFetch` crew lines | applicator | view |
| `FieldView` chemicals | applicator | view |
| `Jobs` crew chemicals | applicator | view |
| `JobDetail` crew chemicals, WPS notice, field sheet, label maximums | applicator | view |
| `JobDetail` product list | applicator, office | crew: view; office: `products` |
| `JobDetail` crop-program lines; `JobLabelCorrectionsNotice`; office job reads; field-work review | office only | stays |

Database side (read live 2026-12-30): definer functions run as owner and are unaffected; `get_product_weights` is one of them and
returns no price. Caller-rights code that names `products`: `get_loader_worksheet_weights` (moved to the view); `get_load_out_snapshot`
(office only); `get_notes_for_entity('product')` (office pages only); four guards on `job_chemicals`, `blend_ticket_products` and
`products`, tables crews cannot write directly (their saves go through definer functions). No row rule on a table crews use reads
`products`. No Realtime publication carries it.

**Who may act:** reads only. Write rules, grants on `products` and data are untouched.

## 2. State and failure

- **Office:** admin, Office and sales reps read `products` exactly as today.
- **Other accounts:** a commission recipient login (`entity_recipient`) has no page; it reads the view like any active profile.
- **Rollout:** PR 1's migration is applied before its app release: the old app keeps working. PR 2's migration waits for that
  release. If it were applied early, an old app would show crews blank product names; the new app's checks stop instead of passing.
- **Already downloaded data** cannot be taken back.
- **Undo:** correct the view or the screen and keep the restriction. Putting the old rule back is a last resort that needs Mason's yes.

## 3. Proof cases (real migrated schema, each user signed in as `authenticated`; PostgREST and the app for embeds)

1. When a driver, applicator or commission recipient reads `products`, then 0 rows (before: every product with prices).
2. When they read `products_crew`, then every product, with exactly the listed columns; asking for a price column is an error.
3. When admin, Office or a sales rep reads `products`, then the same rows and values as before.
4. When an inactive account or `anon` reads either, then nothing or permission denied.
5. When a crew member writes through the view, then permission denied.
6. When an applicator reads loader worksheet weights, then product name and form are the same as before; Office roles get the same payload.
7. When a driver opens a route stop, delivery detail and Mark Delivered, and an applicator opens Jobs, Job Detail, Field View, Mixer and
   the reads behind the prints, then product names, units and label data show, with no failed request, and no response carries a price.
8. When a delivery line's product cannot be read, then the restricted-use check says it could not run, and Mark Delivered, the route stop
   and bulk receipts do not go ahead with an unnamed product.
9. PR 1 alone changes no existing read for any role.

## Open business decisions

None for this change. Application service rates and blend recipe line prices are also readable by crews; they are separate records and a
separate change (follow-up).

## Challenge

Astra (gpt-6.3-astra, high), 2026-12-30, 35 findings on the one-PR draft.

- **Adopted:** 1, 5 (two steps, never a window), 2, 3, 17 (stop on an unnamed product), 13 and 29 (embeds and
  the worksheet payload exercised on the local app; completions and print layouts are covered by their screen tests), 14 (both joins), 18 (remainders), 25 (undo keeps the restriction), 26 (transaction, policy,
  grant, column and function-body checks), 33 (office-only reads stay on `products`).
- **Checked, no change:** 6 (the three role checks require `is_active`; inactive accounts are in the proof), 7, 10, 15 (function and guard
  inventory above), 9 (the picker reads `products` exactly when the user can edit prices), 19, 20 (both already stop on a missing product),
  21 (every crew caller passes its role), 22 (import-graph inventory above), 23 (rules are per role in the database, proven per role),
  24 (sign-out clears cached reads; what a device already showed is out of scope), 28 (paged reads keep their counts; by-id reads now
  check coverage), 31 (each column maps to a listed read or to the shared product label and picker).
- **Unchanged behavior, not this change:** 11, 12 (discontinued products on an old job), 16 (bulk receipts read `customers`), 27, 30, 32.
- **Follow-up:** 4 (Job Detail treats a failed label lookup as loaded, as it did before), 8 (application service rates, blend recipe line prices).
- **Not adopted:** 34, 35 (wider refactor).

## Settled for Luna

- Two PRs on purpose: PR 1 removes no read, so prices stay readable until PR 2 is applied. PR 1 says so in neutral words.
- Service rates and blend recipe prices are a separate follow-up.
