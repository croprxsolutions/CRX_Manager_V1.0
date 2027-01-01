## 2027-01-01 - A farmer's logbook shows only that farm's part of a shared spray

Mason's decision of 2027-01-01. When two farms share a spray, a By Customer logbook made for one of them no longer shows the other, on the screen or in its CSV and PDF.

- On a shared spray it names only the chosen farm, its own fields with their acres, and its own invoices.
- Gallons and product amounts are the farm's part, by acres. The farms' parts add up to the filed record. A part that cannot be worked out is left out, never the whole record's amount.
- The tab and the PDF say so, and both files head the three columns "(part, if shared)". A spray on fields the farm no longer owns is shown whole.
- In the CSV and PDF of every logbook a product without an amount now reads "(amount not known)" instead of only its unit.
- A record of one farm reads exactly as before, its invoice numbers too, whoever pays, apart from the other farm's name. The other logbooks' data, the Record Book, Lot Trace, the Field Dashboard and the stored records do not change.

New migration `20270507110000_logbook_one_farm.sql` (not applied live; goes after `20270506100000`; database first, then the screen). Contract: `docs/plans/2027-01-01-logbook-one-farm-CONTRACT.md`. Proof: `scripts/smoke/prove-logbook-one-farm-real-schema.mjs`. Not checked in a browser; `scripts/local-app/e2e/logbook-multi-field.spec.ts` is updated and not run.
