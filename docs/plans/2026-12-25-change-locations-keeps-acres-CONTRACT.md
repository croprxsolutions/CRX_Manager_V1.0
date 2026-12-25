# Behavior contract: Change Locations keeps what was typed for each field

Read at commit 6841202170 (origin/Dev).

## Facts
- `src/pages/FieldApplicationInvoice.tsx` `handleLocationsSelected` rebuilds every location from the field record each time the Select Locations window is confirmed. Applied acres go back to the field's billable acres; planted acres and wind direction become blank; crop, acreage on file and map number are replaced.
- Applied acres price the invoice: the chemical line quantities on screen, the owner shares, Preview and Save all use them.
- `src/components/field-app/SelectLocationsModal.tsx` reads active fields only and returns only fields it read, so a field on the invoice that was turned off later is dropped when the window is confirmed.
- The window is used by this page alone. The locations sent by Preview and Save come from the page's own list.
- The database functions behind shares, Preview and Save (`derive_customer_shares_from_fields`, `_preview_field_app_invoice_split_impl_20260908`, `_save_field_app_invoice_impl_20260714`) do not look at whether a field is active, so an invoice already holding a turned-off field saves today.
- Decision log 2026-11-21 (33): a job always bills the acres actually sprayed.

## Outcome
1. A field already on the invoice that stays selected keeps its whole row: applied acres (blank and 0 included), planted acres, wind direction, crop, acreage on file and map number.
2. A newly added field starts at its billable acres, with planted acres and wind direction blank, as today.
3. A field that is unselected leaves the invoice.
4. Kept fields stay in their order; added fields follow in the window's order. A kept field keeps its map number and added fields count on from the highest one, so no number is given twice.
5. Chemical quantities and shares are recalculated from the resulting acres, by the existing path.
6. The window also lists a turned-off field when it is already on the invoice, so it stays unless someone unchecks it. Other turned-off fields stay hidden.

Smallest change: one callback in the page and one filter in the window. No database, permission or saved-data change.

## State and failure
- **Existing rows:** an invoice saved with wrong acres before this fix is not corrected; nobody can tell those acres from typed ones.
- **Unselect then confirm, then add the same field again:** it is a new field and starts at its billable acres.
- **Failed field read:** unchanged, the window shows an error and cannot be confirmed.
- **Timing:** the window covers the page, so acres cannot be edited while it is open. Save's own checks (draft changed, retry key) are untouched.

## Proof cases
The real page with the real window, only the database faked:
- Two saved fields with typed acres, planted acres and wind, then a third is added: the first two are sent to Save unchanged, the third gets its billable acres, chemical quantity equals rate times the true acres.
- One of the two is unselected: it is gone, the other keeps its values and map number.
- A turned-off field on the invoice is listed and kept; a turned-off field not on the invoice is not listed.
- Each of those fails on the old code. A fourth case, which already passed, holds the numbering: a field added beside a saved one with no map number never shares its number.

## Open business decisions
None. Rule 6 follows the existing behavior that a saved invoice keeps a turned-off field until someone edits its locations.
