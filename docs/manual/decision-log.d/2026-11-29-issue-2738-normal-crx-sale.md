## 2026-11-29 — #2738: non-Customer vendor lines are normal CRX sales

**Decision (Mason, 2026-11-29, issue #2738):** any job line whose vendor is not `Customer` is a normal CRX sale: it uses the same price and cost path as a no-vendor CRX line, counts in job totals, and draws CRX stock when loaded; only vendor `Customer` is $0 and takes no CRX stock.

**Why:** a non-Customer vendor records where CRX got the product; it does not mean a customer supplied it.

**What this forbids/implies:** derive `customer_supplied = true` only for vendor `Customer`; non-Customer vendor job lines remain CRX demand. The existing holds, purchasing-plan and booking-draw paths already skip Customer lines, so no Taha change is needed for 2.1 job lines. Customer drop-off stock remains Part B and outside CRX `inventory`.
