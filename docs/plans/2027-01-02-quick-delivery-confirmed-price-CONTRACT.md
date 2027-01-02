# Behavior contract: Quick Delivery saves the prices the user confirmed

Date: 2027-01-02. Facts read on `34a9d7eb2f` (Dev). Related: crx-tasks #44, issue #3559 item 5. Status: contract only, nothing built.

## Outcome and authority

- **Rule:** the order and the draft invoice carry exactly the figures on the confirmation the user pressed Create on. If anything moved, nothing is saved, the fresh figures are shown, and the user confirms again.
- **No new pricing policy.** The price is still the customer's tier price (a blank tier 2 or 3 price falls back to tier 1), worked out by the server. The standing discount is still taken by the database, on the invoice only.
- **Who may act:** unchanged. Admin, sales rep and office create quick deliveries, on any active customer; the server checks the role on arrival and again after the wait on the retry key.
- **What the screen sends is never used as a price.** It is only compared with what the server wrote.

### Facts

Reproduced on this checkout's private Docker stack (649 migrations at the commit above), through the real screen signed in as an admin: 10 gallons at $10.00, invented data. "Shown" is the amount in the confirmation.

| What happened | Shown | Order saved | Draft invoice saved |
|---|---|---|---|
| Nothing changed | 100.00 | 100.00 | 100.00 |
| Price to 12.50 while the form is open | 100.00 | 125.00 | 125.00 |
| Price to 12.50 while the confirmation is open | 100.00 | 125.00 | 125.00 |
| Price to 12.50, no invoice | 100.00 | 125.00 | none |
| Customer tier 1 to tier 2 (8.00) while the form is open | 100.00 | 80.00 | 80.00 |
| Standing discount 5%, set before the form opened | 100.00 | 100.00 | **95.00** |
| Standing discount 0 to 10% while the form is open | 100.00 | 100.00 | **90.00** |
| Standing discount 5%, no invoice | 100.00 | 100.00 | none |
| Price to 0.00 while the form is open | 100.00 | refused (below cost), nothing saved | |

The confirmation never mentioned a discount. So there are two separate faults: a stale price, and a discount that is never shown even when nothing changes.

Also observed, in rolled-back calls to the real functions:
- A request that sent a unit price of 1 cent was saved at the server's price: the sent price is ignored.
- A retry with the same key and request after a price change returns the first order. The same key with a changed price is refused with `IDEMPOTENCY_INTENT_MISMATCH`.
- Before commit, the saved lines less `_standing_discount_expected_20261231` plus `_sales_tax_expected_20261231` already equal the invoice total that the commit-time step then stores.
- Admin, sales rep and office can each read the customer's tier and discount, the product prices and the discount switch.
- A delivery saved with "Create draft invoice" unticked **does** get a draft invoice when it is completed: at the saved order price (a later price change did not move it), less the customer's discount rate on that later day.

Read in code only:
- `QuickDeliveryModal.tsx`: products load once per open (`fetchData`), a line's price is set in `addProduct` (line 337) and again only when a customer is picked (`selectCustomer`). The confirmation prints that stored total.
- `_create_quick_delivery_intent_impl_20260802` (newest body `20270430160000`) reads the customer and the products itself and never reads `price_cents`. It reads products twice, once for the credit check and once to write.
- The discount line is added at commit by `_recompute_standing_discount_20261231` (`20270109100200`); the reply's `total_cents` is the amount before it.
- Standing discounts are behind `billing_m4_switch`. It starts off, and a draft made while it is off records 0%. UNVERIFIED: its value on Dev, staging and live (no hosted database was read). The design does not depend on it.
- A quick delivery's order never has the sales tax box ticked (`orders.sales_tax` defaults to false).

### Smallest change

1. **Server.** `create_quick_delivery` gets two optional inputs, `p_expected_order_total_cents` and `p_expected_invoice_total_cents`, both `bigint DEFAULT NULL`. After the existing private step has written everything, and before it returns, it compares **the rows just written** with what was sent. Any difference raises `QUICK_DELIVERY_PRICE_CHANGED` and the whole transaction rolls back. The private step, its prices, stock, credit, commission and audit are not touched.
2. **Screen.** Pressing "Create Quick Delivery" reads the customer, the listed products and the discount switch again, puts the fresh prices on the lines, and only then opens the confirmation with the full figures.

Comparing the written rows, not a second calculation, means no new lock is needed: whatever price the save read, it either equals the confirmed one or nothing is saved. No new table, flag, job, queue or read function.

### What is compared

| Sent | Compared with |
|---|---|
| each line's `price_cents` (the app already sends it) | the unit price on the order line for that product, and on the invoice line |
| expected order total | `orders.total_price` |
| expected invoice total | the invoice's product lines, less its standing discount, plus its sales tax, from the two existing functions named above |

- A full confirmation is an order total, a price on every line, and an invoice total exactly when an invoice is made. If either total is sent but the rest is missing, or an invoice total is sent with no invoice, the request is refused (`QUICK_DELIVERY_CONFIRMATION_INCOMPLETE`).
- With neither total sent (the app in use today), any line price that is sent is still compared, and the totals are not.
- Neither refusal contains an amount or a cost. The screen reads the fresh selling prices itself.

### Every other way in

| Path | Under this rule |
|---|---|
| `QuickDeliveryModal` on the Deliveries page, including the customer deep link | The only app caller. Covered. |
| A call with no retry key | Compared the same way. |
| A retry that finds its receipt | Returns the first result and compares nothing: that save was already checked against what was confirmed then. |
| `_create_quick_delivery_intent_impl_20260802` | No app role may call it; reached only through the function above. |
| Edge Functions, scheduled jobs, offline queue | None calls it. |
| Later edits of the order or draft, the admin's own discount rate on a sale, cancelling, completing | Deliberate later actions with their own rules. Not changed. |

### Price source

One path. Order line: the customer's tier price. Invoice line: the same unit price. Invoice total: the product lines less the customer's standing discount, once. The order total is never discounted, as today.

## State and failure

- **What always holds:** one transaction. A refused save leaves no order, delivery, invoice, stock, commission, notice or receipt.
- **Automatic changes:** none added. The screen never resubmits by itself; fresh figures always need a new press of Create.
- **Existing rows:** none read or changed by the migration. No backfill.

### Timing

| Case | Server | Screen |
|---|---|---|
| Something changes before "Create Quick Delivery" is pressed | not called | the confirmation opens on fresh figures and names what changed, old to new |
| Something changes while the confirmation is open, or while the save waits on a lock | refused, nothing saved | reads again, shows the fresh figures and what changed, asks again |
| Double click | the retry key lets one through; the second gets the same result | the button is also busy |
| The reply is lost, then retried, nothing changed | returns the first delivery | success |
| The reply is lost, a price changes, the user confirms the new figures | the first save stands; `IDEMPOTENCY_INTENT_MISMATCH` with that delivery | opens that delivery with today's "already completed" message |
| Refused for a price change, then confirmed again | the refusal left no receipt, so the same key works | success |
| Two users on one customer | each save is compared on its own | |
| A late reply to an older price read, or one after the form closed | | dropped |
| The price read fails, or a product or the customer is no longer active | not called | no confirmation opens; the message says so and names the product. Old prices are never confirmed. |

- **The key:** one per form until a save is confirmed, as today. The totals join the request fingerprint only when sent, so a retry that spans the migration still matches its receipt.
- **Undo and history:** unchanged.

### What the confirmation shows

- Each line: product, quantity, unit, price, amount.
- **Order total.**
- With an invoice: "Standing discount 5%: −$5.00" (only when there is one), then **Draft invoice total**. This is the amount the invoice is saved at.
- With no invoice: the order total only, and the wording in decision 1. No invoice amount is shown, because none is being saved.
- The form's own total is labelled "Order total", so it is not read as the invoice.
- The existing $0 check runs on the fresh figures.
- Existing kit parts, labels, 44px targets and the widths in `UI_PATTERNS.md`. No restyle.

## Delivery

**Two PRs into Dev, database first.**

1. **Database PR.** Adding inputs changes the function's signature, so the old version is dropped and the new one created in the same transaction. Leaving both would make the app's call ambiguous. Owner, security mode, `search_path` and grants are restated and checked, and the prior body is pinned. Recovery: a reverse file that restores the `20270430160000` version and touches no row.
2. **Screen PR.** Merges only once the migration is applied in that environment. The new screen against the old database cannot save at all, because the old function does not know the new inputs. The same order holds at release: migration applied live first, then the app.

**The app in use today against the new database:**
- Nothing changed: saves as today.
- Price or tier changed: refused instead of silently saved at another price. By the code (not yet watched on screen) it shows only "Failed to create quick delivery", and keeps failing until the form is closed and opened again, which loads the new price.
- Standing discount: still not shown, as today, until the screen PR.
- The reverse must not be run while the new screen is in use.

Other things keyed to the old signature: the cost-exposure allowlist entry (re-keyed from live after the live apply), generated types, `rpcContracts.test.ts`, `docs/reference/rpc-functions.md`.

| PR | Files | Sol list |
|---|---|---|
| Database | new migration | yes |
| | reverse file, real-schema prover, migration text test, `src/types/supabase.ts`, changelog and migration records, `rpc-functions.md` | no |
| Screen | `QuickDeliveryModal.tsx`, new `QuickDeliveryConfirm.tsx` and `quickDeliveryFigures.ts` | yes |
| | their tests, two local browser specs, `QUOTE_TO_DELIVERY.md` | no |

Both PRs need Sol. None of the files in PR #4901 is touched.

## Proof cases

Database: a real migrated local database, each call as the signed-in role. Screen: this checkout's Docker stack through the real screen. Invented data only. Each of the mismatches in the table above is first shown failing on today's version (done).

- D1 When the sent prices and totals match, with and without an invoice, for each of the three roles, then every row written equals what the `20270430160000` version writes for the same request.
- D2 When a price rises, a price falls, the tier changes or the discount changes before the call, then `QUICK_DELIVERY_PRICE_CHANGED`, every table it writes is unchanged, and no receipt is left.
- D3 When two prices change so that the total stays the same, then still refused.
- D4 When a second connection commits a price, tier or discount change while the save waits on the retry key or on stock, then it is refused or saved exactly as confirmed, never anything else.
- D5 When the customer has a 5% discount and the switch is on, then the stored invoice equals the expected invoice total, with one discount line. When the switch is off, then no discount, and an invoice total equal to the order total is accepted.
- D6 When the amounts fall on half a cent, with several lines and fractional quantities, then the figures worked out by the screen equal the stored ones.
- D7 When the request matches a receipt after a price change, then the first result returns and nothing is written. When a receipt was stored before the migration, then the same old-style retry still returns it.
- D8 When a refused request is confirmed at the new figures with the same key, then one order is saved.
- D9 When the old app's request is sent: unchanged prices save, a stale price is refused, and the totals are not compared.
- D10 When a confirmation is incomplete, then refused. When a driver, an applicator, an inactive user or nobody is signed in, then refused as today, before any comparison.
- D11 No refusal this change adds contains an amount, a cost or a row, for any role.
- D12 Exactly one version of the function exists; attributes and grants are unchanged; the file refuses a drifted body; the reverse restores the old version and the migration applies again.
- S1 When each change in the table above happens before the press, then the confirmation shows the fresh figures and what changed, and the saved order and invoice equal them.
- S2 When the change happens with the confirmation open, then nothing is saved, the new figures appear, and only a second press saves.
- S3 When there is a discount, then the confirmation shows the order total, the discount and the invoice total, and the stored invoice matches to the cent. With no invoice, no invoice amount is shown.
- S4 When the price read fails or is slow, a product was made inactive, or the form is closed meanwhile, then nothing old is confirmed.
- S5 When the save's reply is lost and the user tries again, with and without a price change, then one delivery exists and the screen opens it.
- S6 **Downstream:** a delivery made each way is completed and its draft posted, by the real functions. The posted invoice equals the confirmed invoice total. For a no-invoice delivery, the draft made at completion is the confirmed order total less the discount rate of that day.

## Known limits, not changed here

- The credit-limit warning counts the order total, before the discount.
- The draft's date, sales tax on quick deliveries and the optional retry key are other items of #3559.
- What happens when a request is repeated after its 24-hour receipt expires is a separate recorded item (v0.6.0 accepted issues, item 20). These lines are carried over as they are.

## Challenge

Not run yet. The lead runs it next (`gpt-6.3-astra`, high) and this section records the result.

## Open business decisions

1. **What the confirmation says when "Create draft invoice" is unticked.** Today it says "No invoice will be created", but completing the delivery makes a draft anyway (To-Do decision 35, KI-204, still open).
   - A. Keep that behaviour and say so: "No invoice now. A draft invoice is made when the delivery is completed, less any standing discount on that day." Nothing goes unbilled, and the words become true.
   - B. Make completion respect the unticked box. Staff must then remember to invoice by hand, so sales can go unbilled. This is a change to completion, outside this work.
   - C. Leave the words as they are. The confirmation stays wrong.
   - **Recommended: A.**
