# Behavior contract: Change Locations keeps what was typed for each field

Read at commit 6841202170 (origin/Dev).

## Facts
- `src/pages/FieldApplicationInvoice.tsx` `handleLocationsSelected` rebuilt every location from the field record each time the Select Locations window was confirmed. Applied acres went back to the field's billable acres; planted acres and wind direction became blank; crop, acreage on file and map number were replaced.
- Applied acres price the invoice: the chemical line quantities on screen, the owner shares, Preview and Save all use them.
- `src/components/field-app/SelectLocationsModal.tsx` read active fields only and returns only fields it read, so a field on the invoice that was turned off later was dropped when the window was confirmed.
- The window is used by this page alone. The locations sent by Preview and Save come from the page's own list.
- The five database functions behind shares, Preview and Save do not look at whether a field is active (repository and production, read-only check 2026-12-25), so an invoice already holding a turned-off field saves today.
- Admins and sales reps, the only people who can save this invoice, may read every field, turned off or not (policy `fields_select`, same check).
- No saved production invoice was affected (same check).
- Invoices made by Split Billing are saved with no map numbers at all; this page always saves a number for every row.
- Decision log 2026-11-21 (33): a job always bills the acres actually sprayed.

## Outcome
1. A field already on the invoice that stays selected keeps its row as it is on the screen: applied acres, planted acres, wind direction, crop, acreage on file and map number.
2. A newly added field starts at its billable acres, with planted acres and wind direction blank, as before.
3. A field that is unselected leaves the invoice. At least one field must stay selected, as before.
4. Kept fields stay in their order; added fields follow in the window's order. A kept field keeps its map number. Added fields count on from the highest number among the kept ones, where a kept field without a number counts as its position in the list, which is the number Preview and Save send for it.
5. Chemical quantities and shares are recalculated from the resulting acres, by the existing path.
6. The window also lists a turned-off field when it is on the invoice as it stands on the screen, so it stays unless someone unchecks it, and marks it "(inactive)". Other turned-off fields stay hidden.

Smallest change: one callback in the page, one filter and one label in the window. No database, permission or saved-data change.

## State and failure
- **Unselect, confirm, then add the same field again:** it is a new field and starts at its billable acres. Unchecking and rechecking before confirming changes nothing.
- **Failed field read:** unchanged, the window shows an error and cannot be confirmed.
- **Timing:** confirming uses the page's current rows, including acres typed and not saved. Save's own checks (draft changed, retry key) are untouched.

## Proof cases
The real page with the real window, only the database faked (`src/pages/FieldApplicationInvoice.changeLocations.test.tsx`):
- Two fields with typed acres (one typed just now, unsaved), planted acres and wind, then a third is added: the first two are sent to Save unchanged, the third gets its billable acres, chemical quantity equals rate times the true acres.
- One of the two is unselected: it is gone, the other keeps its values and map number.
- A turned-off field on the invoice is listed, marked inactive and kept; a turned-off field not on the invoice is not listed.
- Each of those fails on the old code. A fourth case, which already passed, holds the numbering: a field added beside a saved one with no map number never shares its number.

The real page against a real migrated local database (`scripts/local-app/e2e/change-locations-keeps-acres.spec.ts`): the same journey through Save and reload, checking the stored rows and the invoice total. It fails on the old code.

## Open business decisions
None raised by this change. Rule 6 follows the existing behavior that a saved invoice keeps a turned-off field until someone edits its locations.

## Challenge
`gpt-6.3-astra`, high, 2026-12-25: 68 findings.
- **Corrected here:** the numbering rule for a kept field without a number, "as it is on the screen", what counts as on the invoice, uncheck and recheck, and the last field.
- **Added as proof:** a run against a real database that checks the stored rows and the total. The typed but unsaved case was already in the test.
- **Answered with evidence:** who may read turned-off fields, whether the database functions care, which map numbers exist, and whether saved bills were affected (Facts).
- **True before this change and left alone:** listed in `docs/manual/known-issues.d/2026-12-25-select-locations-window-followups.md` where they can mislead staff. Not changed or settled here: that a grouped invoice follows the field's current billing split when it is saved, and that a customer whose last field is removed drops out of the group.
- **Not taken:** a separate "already on this invoice" list with explicit add and remove actions. The filter gives the same result with one line.

## Settled for Luna
- "Select all" with a filter on replaces the hidden selection: true before this change, deferred to the known-issues entry above.
- A turned-off field removed and confirmed cannot be re-added from the window: deferred to the same entry.
- The id list in the field filter could make a long address: an invoice would need about 200 fields; `src/lib/dispatchDisplay.ts` `chunkIds` documents 200 ids as under the limit.
