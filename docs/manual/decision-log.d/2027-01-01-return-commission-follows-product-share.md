## 2027-01-01 — A return takes back commission by the share of product returned

**Decision (Mason, 2027-01-01):** a credited return reduces the rep's pending commission by the share of product that came back, measured in units at the booked price, not at the price invoiced.
**Why:** measured at the invoice price, a sale billed below its booked price kept some commission after everything came back. Example: 10 units booked at $10 with $40 commission, billed at $8, all returned. The invoice price would leave the rep $8; this rule leaves $0.
**What this forbids/implies:** never value a return at the invoice price on the commission rows. This replaces that part of Taha's 2026-12-08 design. The profit reports still value returns at the price invoiced. Built in `20270508150000_commission_follows_credited_returns.sql` (PR #4864).
