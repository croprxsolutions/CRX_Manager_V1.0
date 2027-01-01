## 2026-12-30 — Each farm's Split Billing invoice carries its own acres and fields (#3269)

**Decision (Mason, 2026-12-30):** each farm's invoice from Split Billing shows that farm's acres and fields, not the whole job's.
**Why:** a farm with 8.2 of 59 acres got a bill that said 59, named fields it has no share of, and worked out its price per acre from 59.
**What this forbids/implies:** the rule is in the database (`20270505100000_split_billing_sprayed_fields_and_farm_acres.sql`). Each farm's acres are rounded to the hundredth, so they can add up to about 0.01 more or less than the job. Invoices already saved are not changed, and none is saved again only for this, because a save prices its lines again.
