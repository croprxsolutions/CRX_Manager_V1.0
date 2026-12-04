# Product Detail stale save contract — issue #2953

**Behavior contract, 2026-12-04.** Source checkout: `64bc6e15951288a807350792d72a6705d2709086`.

## Outcome and authority

An admin saving an older Product Detail page may change only the detail fields whose normalized values differ from the product that page loaded. The existing admin-only product update path and database rules remain authoritative. The save stays in `src/pages/ProductDetail.tsx` and uses the current `supabaseUntyped` client and `checkMutationResult` path; no RPC, schema, migration, permission or UI-layout change is needed.

The screen currently updates `products` directly. Its save bar is rendered only for admins (`ProductDetail.tsx` near 2390), and the base products UPDATE policy requires `is_admin()` for both `USING` and `WITH CHECK` (`20260206172436_create_full_schema_v2.sql` near 492-496). Existing database triggers continue to enforce grouped-product ownership, rate and product setup rules.

## State and failure

- Normalize detail values with `normalizedProductSetup` before comparing them to the loaded `persistedProduct`. Trimmed text, parsed intervals, and `use_timings` compared as a sorted set must not create a write when their normalized meaning is unchanged.
- Put only changed non-pricing fields in the update. Preserve parent-owned field removal for grouped sizes, never send rate keys, keep the EPA-change rule that drops the REI/PHI not-applicable ticks, and add `updated_at` only when at least one detail field is being updated.
- Keep the `id` and `pricing_version` filters. Match every sent field against its loaded value: `.is(field, null)` for null and `.eq(field, value)` otherwise. For `use_timings`, combine `contains` and `containedBy` against the loaded array so both directions of set membership must match. Supabase JS encodes these as PostgREST array containment filters (`cs` and `cd`); PostgREST ANDs filters by default. Keep REI/PHI and EPA label checks in the existing interval matcher without duplicate filters.
- If no detail value differs, send no update and do not report or log an update. If any sent field no longer matches what this page loaded, zero returned rows retain the existing message: “Product details changed after this page loaded. Reload before saving.”
- If another admin changed an unsent field, this patch leaves that newer value alone. A conflicting edit to a field this admin also changed is refused.

## Proof cases

- When only SKU changes, the patch contains SKU and `updated_at`, not the loaded manufacturer or other unchanged detail fields; the query matches SKU's loaded value and retains the pricing-version guard.
- When a changed field was null on load, its predicate uses `.is(field, null)`; a changed `use_timings` set is matched in both containment directions.
- When the update returns zero rows without an error, Product Detail shows the existing reload-before-saving message.
- When a grouped size saves, parent-owned fields remain absent; rate keys remain absent; changing EPA still drops both not-applicable ticks; REI/PHI edits still match the loaded interval pair and EPA.
- When normalized text or interval input has the same value as loaded, or `use_timings` has the same entries in a different order, no update is sent.

Unit and page tests use synthetic Product rows and a Supabase-like query recorder. The requested local type, lint, code-health, focused Vitest and doc-drift commands are the delivery checks. No live product row or hosted database will be written for this UI-only fix.

## Delivery

Commit on `fix/gh-2953-product-detail-stale`; do not push. Expected scope: `ProductDetail.tsx`, the adjacent `productSetup` matcher and tests, the Product Detail tests, this contract, the plan-contract pilot log, and a new `docs/changelog.d/` entry. No other page, migration, or Taha-lane file.

## Open business decisions

None. Mason supplied the behavior rule for this issue.

## Cold challenge and settlement (2026-12-04)

Challenged cold by Claude (Opus, read-only, 20 findings; Codex's runner could not reach Claude Code, so the orchestrating Claude session ran it). No finding needed a Mason business decision. Settled:

- **Design narrowed (findings 4, 5, 11, 20).** One shared function returns the normalized diff between the page's draft and the loaded product. It drives BOTH the save payload and `productDetailsChanged`, so the dirty flag and what is sent can never disagree. Every non-pricing field is sent only when that diff says it changed (the old `PRODUCT_FIELDS_WRITTEN_ELSEWHERE` rule generalized). Only short identity fields get a loaded-value match: `product_name`, `sku`, `manufacturer`, `category`, `vendor`, `container_type`, `signal_word`, `is_rup`, plus the existing interval matcher for REI/PHI/EPA and `use_timings` (set match). Free-text notes (`notes`, `internal_notes`, `quoting_notes`) and `container_size` (unbounded `numeric` that may not round-trip through a JS double) are sent only when changed but stay last-save-wins: no long text in the request URL, no unmatchable numbers.
- **Empty vs null (findings 3, 8, 9).** The diff treats `''` and `null` as equal for text fields and ignores fields that are never sent (rate keys; parent-owned fields on a grouped size). If nothing is left to send, no update is sent, the form resets to the loaded product (dirty cleared) and the page says "No changes to save." — no "Product updated" toast and no `product_updated` log.
- **Label fields tie to the label (finding 7).** When `signal_word` or `is_rup` (or REI/PHI) is sent, the update also matches the loaded `epa_registration` (null-safe), so a stale tab's label edit never lands on a newer label. The per-field loop never adds a second `epa_registration` filter when the interval matcher already added one (finding 17).
- **use_timings (finding 12).** `contains` + `containedBy` against the loaded array is required, not optional: the sync trigger stores display order. It is safe because codes match `^[a-z][a-z0-9_]*$` (20261103210000_product_use_timings.sql:36).
- **pricing_version (finding 6).** Kept unchanged: today's behavior, out of this issue's scope.
- **Category vs timings (finding 16).** Accepted: the database's existing category/timing refusal is the message.
- **Refusal message (finding 18).** Declined for now: the existing reload message stays.
- **Policy citation (finding 15).** The current `products_update` policy is `20260206174345_fix_security_and_performance_issues.sql:280` (`is_admin()` both ways).
- **Re-read after save (finding 14).** Required: a successful save re-reads the product (`fetchProduct`) so a second save in the same tab matches fresh values. Proof case added.
- **Known limits, logged as follow-ups, not fixed here (findings 1, 13, 19).** (1) A tab still running the pre-deploy app version keeps sending every field until reloaded; only a server-side guard closes that, which is a separate database change. (13) Existing: `sync_product_use_timings` re-orders `use_timings` on every UPDATE, which can make `guard_product_parent_values` refuse a grouped size's save. (19) Products list inline edit and Label Data Quality write product fields with no stale check.

## Added proof cases (findings 2, 10, 14)

Run against a real local Supabase (PostgREST + Postgres, local Docker, test rows only) with two sessions, through supabase-js exactly as the page builds the query:
- (a) Session A loads; B changes manufacturer; A saves a SKU-only change → saved, B's manufacturer kept.
- (b) Same-field conflict (both change SKU) → zero rows, reload message.
- (c) `use_timings` stored in a different order than loaded, unchanged by A → A's other edit saves; A changes timings after B changed them → zero rows.
- (d) B commits a new EPA number; A's stale REI or signal-word edit → zero rows.
- (e) A legacy SKU with leading/trailing spaces is corrected → the match finds the row (PostgREST keeps edge spaces).
- (f) Two saves in a row in one tab both succeed; a whitespace-only change sends nothing and shows "No changes to save."
