## 2026-12-23 — Very small ounce amounts are awkward in gallons

**Severity:** LOW. **Area:** Jobs, loader worksheets, stock. **Status:** OPEN.
**Owner:** unassigned.

Since 2026-12-22 a job line's total is in the product's stock unit, usually gallons, kept to 4 decimals. Nothing is billed wrongly. Four small effects remain:

- The loader worksheet and master mix sheet refuse a product when one load needs less than about 0.005 gal (0.64 fl oz) and rounding would move it over 1%. The refusal says the amount is too small. The fix is to print small per-load amounts in the rate's own unit (1 fl oz, not 0.0078 gal), which would also be easier to measure.
- A job whose blend ticket already took the product can draw up to 0.00005 gal more when it is finished. With an empty shelf that can add a false "SHORT STOCK" note. The line is already flagged for review as counted by a ticket.
- Finishing a job scales the total to the acres sprayed and rounds it to 4 decimals. When almost nothing was sprayed (0.01 of 100 acres at 0.5 fl oz/ac), the stock draw rounds to 0 instead of 0.00004 gal. The most one line can miss is 0.00005 gal, about 0.006 fl oz (0.2 mL), once per job. The invoice rounds the same figure the same way on purpose, so stock and bill still agree. Mason decided on 2026-12-23 to leave it: `docs/manual/decision-log.d/2026-12-23-tiny-sprayed-amounts-may-round-to-zero.md`.
- The same rounding can leave a finished job that will not invoice: when so little was sprayed that a priced line comes to less than half a cent (0.032 of 33 acres at 1 fl oz/ac and $23.04 a gallon), the invoice refuses the line, and with it the job. The decision above keeps the rounding and never stops the crew. Mason decided on 2026-12-31 to keep the refusal rather than bill the line at $0.00: `docs/manual/decision-log.d/2026-12-31-invoice-keeps-refusing-lines-under-half-a-cent.md`.
