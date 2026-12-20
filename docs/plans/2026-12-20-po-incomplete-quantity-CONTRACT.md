# Bulk PO import quantity correction

## Behavior contract

On staging `8adc25fbb0`, Bulk PO Import correctly rejects a half-entered quantity. After entering `2e` and leaving the box, Chromium reports an empty value but retains editing text. Typing `0.09` next produced `2e009` and cleared the invalid flag in the local browser test. That text parses as two billion. The check stopped before submitting anything.

On blur, including a focus change to another window that fires blur, check the input's own badInput flag. If set, explicitly restore the settled row value. This clears the browser's hidden editing text for an accepted incomplete edit, including when the field was blank to begin with. Keep the existing invalid row state until corrected. Never substitute a previous amount. A valid quantity stays unchanged. A rejected edit must leave the submitted value intact. This change covers the Bulk PO Import quantity input. Editing an existing order uses a different control. Reuse its NumberBox blur callback in `src/components/purchase-orders/BulkPOImport.tsx` and add `scripts/local-app/e2e/po-quantity-integration.spec.ts`. Update the existing `BulkPOImport.test.tsx` invalid input case to check the explicit reset in CI. The browser already exposes badInput and the existing component tests cover the logical value, but they cannot reproduce the browser's text buffer.

No new permission, stored draft, data conversion, calculation, retry or lifecycle change. Existing Admin and sales rep access, matched product checks, confirmed row locks, pending import receipts and the idempotent `save_purchase_order` call stay in place. The RPC validates the submitted items and derives authority on the server. It cannot reconstruct keystrokes. No database change or edits to existing orders. Revert this UI change to roll back.

## Local proof

- When an admin types an incomplete quantity on an invented PO with a matched gallon product, manually entered unit cost and no OCR line total and leaves the field, the browser badInput flag changes from true to false while the row stays blank and invalid and import cannot submit it.
- When the admin types `0.09` without selecting or clearing the previous text, the box and the actual saved draft line must read `0.09`. Verify the detail after opening it and confirm no receipt of stock. Stub only document extraction.
- When an edit is attempted on a locked import, the existing component tests must keep the submitted quantity unchanged. Ordinary complete decimals and number fields outside this input retain their behavior. Check the existing purchase import and number box suites.

The real Chromium typing test is authoritative for hidden browser text. Other browsers remain unverified. The existing quantity rules and the requested behavior for #4137 settle these cases.
