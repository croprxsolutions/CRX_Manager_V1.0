# Load-Out vendor bill navigation

- An admin opening a different purchase order on the New Vendor Bill route starts a fresh draft for that order. Clear the previous draft fields immediately and wait for the new PO and vendor before allowing Create. Changes to unrelated URL parameters leave the draft alone.
- An unresolved save takes precedence over the link. The existing durable retry must use the original PO, vendor, amount and request key. The admin-only route and `create_vendor_bill` retain their existing role, PO, vendor and amount checks.
- Report vendor and PO lookup failures separately and let the admin retry. Keep Create and payment-term entry blocked until the linked vendor's defaults are ready. A malformed, missing or ineligible link can be replaced using the existing picker. Use the PO's saved vendor ID even after a rename, and match the printed name only for legacy POs with no linked ID.
- Prove a same-page switch between two POs and back in the local browser, including blank amounts and denied direct access as a sales rep. Drop the response to a real local bill save, switch the URL, and replay the original request without creating a second bill. Keep the invalid-link and failed-lookup recovery cases and the focused exact-retry tests.
- This UI correction adds no database changes. The separate Load-Out snapshot remains the staging prerequisite.
