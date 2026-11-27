## 2026-11-27 — A return credits the exact posted invoice line it reverses (A2)

- A return is now credited from the posted invoice lines its units were billed on, never the order price (Mason, 25 Nov). Order at $48.80 with the invoice lowered to $46.80: a return of 2 credits $93.60, not $97.60.
- Without a pick, units are taken from the oldest posted line first (by posting time, then line). The server also accepts one picked line per return line (`source_invoice_item_id`); there is no picker on the screen. A return that spans two invoices credits each line at its own rate, and returning a line in parts adds up to exactly what it billed.
- A credit is never more than what the grower paid for those units: after one lot is credited, a unit from a second lot at another price credits that lot's own price, tax included (fixes the pooled $150.63 / $0 cases Sol found on #2066). An older over-credit on a line leaves only what is left.
- Units still on a draft invoice wait until it is posted, with or without tax. Units on no invoice get no credit (Taha, 27 Nov; Bill the rest takes them off what is owed).
- A return priced at the order price before this change is priced from its posted lines when it is received or credited, with an audit row (this replaces #2066's "credit it by hand" refusal for a line billed at two prices).
- The New Return screen shows a credit preview per line: which invoice each unit comes from, at what rate, and units not billed yet.
- Migration `20270315170000_return_credit_invoice_line` (not applied; after #2066's `20270315140000`). Proof: `node scripts/smoke/prove-return-credit-invoice-line-real-schema.mjs`.
