# Product Detail stale save contract — issue #2953

**Behavior contract, 2026-12-04.** Source checkout: `64bc6e15951288a807350792d72a6705d2709086`.

## Outcome and authority

An admin saving an older Product Detail page may change only the detail fields whose normalized values differ from the product that page loaded. The existing admin-only product update path and database rules remain authoritative. `src/pages/ProductDetail.tsx` uses the exported payload and update helpers in `src/lib/productSetup.ts` with the current `supabaseUntyped` client and `checkMutationResult` path; no RPC, schema, migration, permission or UI-layout change is needed.

The screen currently updates `products` directly. Its save bar is rendered only for admins (`ProductDetail.tsx` near 2390), and the base products UPDATE policy requires `is_admin()` for both `USING` and `WITH CHECK` (`20260206172436_create_full_schema_v2.sql` near 492-496). Existing database triggers continue to enforce grouped-product ownership, rate and product setup rules.

## State and failure

- Normalize detail values with `normalizedProductSetup` before comparing them to the loaded `persistedProduct`. Only `product_name`, `category`, `sku`, `epa_registration`, `vendor` and `manufacturer` are trimmed before comparison; all other fields compare as entered, with an empty input equal to a stored blank (null), so clearing a field that was already blank sends nothing. Parsed intervals and `use_timings` compared as a set must not create a write when their meaning is unchanged.
- Put only changed non-pricing fields in the update. Preserve parent-owned field removal for grouped sizes, never send rate keys, keep the EPA-change rule that drops the REI/PHI not-applicable ticks, and add `updated_at` only when at least one detail field is being updated.
- Keep the `id` and `pricing_version` filters. Match sent identity fields (`product_name`, `sku`, `manufacturer`, `category`, `vendor`, `container_type`, `unit_size`, `product_form`, `inventory_unit`, `container_unit`, `signal_word`, and `is_rup`) against their loaded values: `.is(field, null)` for null and `.eq(field, value)` otherwise. When `epa_registration`, `signal_word`, `is_rup`, or any REI/PHI field is sent, add exactly one null-safe filter for the loaded `epa_registration`. For `use_timings`, combine `contains` and `containedBy` against the loaded array so both directions of set membership must match. Supabase JS encodes these as PostgREST array containment filters (`cs` and `cd`); PostgREST ANDs filters by default.
- If no detail value differs, send no update and do not report or log an update. If any sent field no longer matches what this page loaded, zero returned rows retain the existing message: “Product details changed after this page loaded. Reload before saving.”
- If another admin changed an unsent field, this patch leaves that newer value alone. A conflicting edit to a field this admin also changed is refused.
- The accepted last-save-wins fields are `notes`, `internal_notes`, `quoting_notes`, `container_size`, `max_label_rate`, and `max_label_rate_unit`; concurrent edits to those same fields can be overwritten.

## Proof cases

- When only SKU changes, the patch contains SKU and `updated_at`, not the loaded manufacturer or other unchanged detail fields; the query matches SKU's loaded value and retains the pricing-version guard.
- When a changed field was null on load, its predicate uses `.is(field, null)`; a changed `use_timings` set is matched in both containment directions.
- When the update returns zero rows without an error, Product Detail shows the existing reload-before-saving message.
- When a grouped size saves, parent-owned fields remain absent; rate keys remain absent; changing EPA still drops both not-applicable ticks; REI/PHI edits still match the loaded interval pair and EPA.
- When normalized text or interval input has the same value as loaded, or `use_timings` has the same entries in a different order, no update is sent.

Unit and page tests use synthetic Product rows and a Supabase-like query recorder. The requested local type, lint, code-health, focused Vitest and doc-drift commands are the delivery checks. No live product row or hosted database will be written for this UI-only fix.

## Delivery

Leave changes uncommitted on `fix/gh-2953-product-detail-stale` as requested. Scope: Product Detail, exported `productSetup` helpers and tests, the local proof script, this contract, the plan-contract pilot log, a `docs/changelog.d/` entry, and the related known-issue note. No other page, migration, or Taha-lane file.

## Open business decisions

None. Mason supplied the behavior rule for this issue.

## Cold challenge and settlement (2026-12-04)

Challenged cold by Claude (Opus, read-only, 20 findings; Codex's runner could not reach Claude Code, so the orchestrating Claude session ran it). No finding needed a Mason business decision. Settled:

- **Design narrowed (findings 4, 5, 11, 20).** One shared function returns the normalized diff between the page's draft and the loaded product. It drives BOTH the save payload and `productDetailsChanged`, so the dirty flag and what is sent can never disagree. Every non-pricing field is sent only when that diff says it changed (the old `PRODUCT_FIELDS_WRITTEN_ELSEWHERE` rule generalized). Only short identity fields get a loaded-value match: `product_name`, `sku`, `manufacturer`, `category`, `vendor`, `container_type`, `signal_word`, `is_rup`, plus the existing interval matcher for REI/PHI/EPA and `use_timings` (set match). Free-text notes (`notes`, `internal_notes`, `quoting_notes`) and `container_size` (unbounded `numeric` that may not round-trip through a JS double) are sent only when changed but stay last-save-wins: no long text in the request URL, no unmatchable numbers.
- **Empty vs null (findings 3, 8, 9).** The diff treats `''` and `null` as equal for text fields and ignores fields that are never sent (rate keys; parent-owned fields on a grouped size). If nothing is left to send, no update is sent, the form resets to the loaded product (dirty cleared) and the page says "No changes to save." — no "Product updated" toast and no `product_updated` log.
- **Label fields tie to the label (finding 7).** When `epa_registration`, `signal_word`, `is_rup` or any REI/PHI field is sent, the update matches the loaded `epa_registration` once (null-safe), so a stale tab's EPA or label edit never lands on a newer label. The interval matcher adds no second EPA filter (finding 17).
- **Additional loaded-value matches.** `product_form`, `inventory_unit`, `container_unit` and `unit_size` join the identity fields matched against their loaded values, with null-safe filters.
- **Comparison and accepted last-save-wins fields.** Only `product_name`, `category`, `sku`, `epa_registration`, `vendor` and `manufacturer` are trimmed before comparison; other fields compare as entered, with an empty input equal to a stored blank (null), so clearing a field that was already blank sends nothing. `notes`, `internal_notes`, `quoting_notes`, `container_size`, `max_label_rate` and `max_label_rate_unit` remain accepted last-save-wins fields.
- **use_timings (finding 12).** `contains` + `containedBy` against the loaded array is required, not optional: the sync trigger stores display order. It is safe because codes match `^[a-z][a-z0-9_]*$` (20261103210000_product_use_timings.sql:36).
- **pricing_version (finding 6).** Kept unchanged: today's behavior, out of this issue's scope.
- **Category vs timings (finding 16).** Accepted: the database's existing category/timing refusal is the message.
- **Refusal message (finding 18).** Declined for now: the existing reload message stays.
- **Policy citation (finding 15).** The current `products_update` policy is `20260206174345_fix_security_and_performance_issues.sql:280` (`is_admin()` both ways).
- **Re-read after save (finding 14).** Required: a successful save re-reads the product (`fetchProduct`) so a second save in the same tab matches fresh values. Proof case added.
- **Known limits, logged as follow-ups, not fixed here (findings 1, 13, 19).** (1) A tab still running the pre-deploy app version keeps sending every field until reloaded; only a server-side guard closes that, which is a separate database change. (13) Existing: `sync_product_use_timings` re-orders `use_timings` on every UPDATE, which can make `guard_product_parent_values` refuse a grouped size's save. A grouped size's signal-word/RUP check uses that size's own EPA, not its parent's EPA. (19) Products list inline edit and Label Data Quality write product fields with no stale check.

## Added proof cases (findings 2, 10, 14)

Run against a real local Supabase (PostgREST + Postgres, local Docker, test rows only) with two sessions, through supabase-js exactly as the page builds the query:
- (a) Session A loads; B changes manufacturer; A saves a SKU-only change → saved, B's manufacturer kept.
- (b) Same-field conflict (both change SKU) → zero rows, reload message.
- (c) B writes the same `use_timings` set in another order; A's unrelated edit saves. A changes the timing set over unchanged stored timings and saves; if B changed the set, A's stale timing edit returns zero rows.
- (d) A stale EPA-only edit after B changes EPA returns zero rows; an EPA edit over unchanged stored EPA saves. Signal-word and REI edits save while EPA is unchanged; stale signal-word or REI edits after B changes EPA return zero rows.
- (e) A legacy SKU is created trimmed, then planted with leading/trailing spaces through local PostgreSQL replication-role SQL and corrected through the page helper. `LOCAL_DB_CONTAINER` must start with `crx-screen-`; without it this case is skipped and the script exits nonzero.
- (f) Two saves in a row in one tab both succeed using each fresh read; a whitespace-only change sends nothing and shows "No changes to save." Cleanup removes each test product's `product_change_history` rows before the product through the same guarded local PostgreSQL container. Without that container, the script reports leftover product IDs.

## Review round 2 settlement (Opus, 2026-12-04, commit 1956c9b2c)

- MED 1 / LOW 2 (blanked note sent as a change): fixed. Every detail field treats an empty input and a stored null as the same blank; the unit test now asserts a blanked-but-unchanged note sends nothing and a cleared real note still sends `''`.
- LOW 3 (tick lock vs payload on a spacing-only EPA edit): fixed. `epaRegistrationKey()` mirrors the database trigger's EPA spelling rule; the tick lock and the payload's tick drop both use it, so a spacing/case-only EPA correction keeps the ticks, as the trigger does.
- LOW 4 (reload toast when a newer read takes over): fixed; a skipped re-read counts as fresh, like the cost reads.
- LOW 5 (label fields stale after a failed re-read): accepted. The page already says "Saved. Reload this Product before making another change." and the next details save is refused against the old loaded row.
- LOW 6 (nullable `is_rup`): refuted. `is_rup boolean NOT NULL DEFAULT false` (20260213200000_phase7_reporting_compliance_rebates.sql:10).
- LOW 7 (mocked page tests check query shape): the two assertions that could never fail were removed. The business outcomes (another admin's change survives; a stale same-field edit is refused) are proven against the real migrated database by `scripts/smoke/prove-product-detail-stale-save-local.mjs` (12/12 PASS after this round), which plan-contract requires anyway since a mock does not prove a query.
- LOW 8 (grouped size unlocked while the parent loads): refuted. `parent` is `undefined` while loading or after a failed read, so `parentOwned = parent !== null` is true and those inputs stay locked (ProductDetail.tsx:313).
- NIT 9 (duplicate tick-memory reset): declined; harmless and both resets point the same way.

## Sol round 1 settlement (head a260a1777, verdict CLEAN, 0 counted findings)

- MED (EPA lookup preview race, ProductDetail.tsx:550): deferred, logged in the known-issues note. A late lookup reply can replace the preview of a newer lookup; the draft action already refuses a mismatched registration, so no wrong value is saved. Fixing it touches a Sol-list file and is separate work.
- MED (proof script lane binding, prove-product-detail-stale-save-local.mjs:374): fixed. Cleanup now counts deleted products and fails unless every created product was deleted from `LOCAL_DB_CONTAINER`, so a container from a different lane than `SUPABASE_URL` can no longer print `CLEANUP PASS`.
- MED (stored name/SKU in the request URL, productSetup.ts:294): deferred, logged. An over-long value makes the next save fail with an error (nothing is overwritten); names and SKUs in use are short.
- LOW (superseded reload counts as success, ProductDetail.tsx:628): deferred; the stale banner still locks editing and asks for a reload.
- LOW (activity message uses the old draft's name, ProductDetail.tsx:979): deferred, logged; wording only, the save itself is correct.
- LOW (timing-order case edits only the SKU, proof :234) and LOW (consecutive-save case reads for itself, proof :335): accepted. Order-insensitive timing filters are covered by `productSetup.test.ts`, the post-save refresh by the page test; the database proof covers what a mock cannot.
- LOW (12/12 not bound to this head): fixed. Rerun on head a260a1777 plus this proof fix against local lane `crx-screen-b44f410a`: 12/12 PASS, cleanup removed 13 of 13 test products.
