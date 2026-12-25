## 2026-12-25 - Field application invoice: Change Locations keeps the acres typed for each field

Opening Change Locations on a field application invoice and confirming it rebuilt every location from the field record. Applied acres typed for a field went back to the full field, and planted acres and wind direction were lost, so the customer could be billed for acres that were not sprayed.

- A field that stays selected now keeps its whole row: applied acres, planted acres, wind direction, crop and map number. Only a newly added field starts at its billable acres. An unselected field leaves the invoice.
- Kept fields stay in order, and added fields follow with the next map numbers.
- The window also lists a field that was turned off after it went on the invoice, marked "(inactive)", so confirming no longer drops it. Other turned-off fields stay hidden.

Screen only: no database change. Contract: `docs/plans/2026-12-25-change-locations-keeps-acres-CONTRACT.md`.

Proof: `src/pages/FieldApplicationInvoice.changeLocations.test.tsx` drives the real page and the real window with a faked database and checks what Save sends; three of its four cases fail on the old code. An older test expected the reset and now expects the kept acres.

Not corrected: an invoice already saved with the full-field acres keeps them; those acres cannot be told apart from typed ones.
