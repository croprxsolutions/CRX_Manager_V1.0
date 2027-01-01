## 2026-12-30 - Each farm on a field job pays its own price

New migration `20270508160000_farm_own_price_level.sql` (not applied anywhere live; goes after `20270508150000`).

A field job is made with products and rates. Before, everyone who paid for it was billed one price per product, normally the one on the job screen. Now, on tank-stock jobs and ordinary jobs, every farm that pays, the job customer included, is billed:

- **the price in a Firm section of its own sent quote**, else **its own price level** at the first spray day's price (a blank level 2 or 3 price falls back to level 1). On a tank-stock job a product that was not in the recipe has the price of the day it was first sprayed, as before. A quote's price counts as sent also when it was lowered on the quote since, or raised with the grower's agreement recorded (the rule of 2026-10-27).
- **The price on the job screen is an estimate** and sets no bill. The office can still pick or type a price on a tank-stock job's Billing tab, for everyone on the job.
- **When a farm's Firm quotes do not give one price** (two prices, another unit, two units that come to different prices, only some of its fields, changed since they were sent) nothing is guessed. The bill preview, or the refusal at Create Invoice, names the farm and the product. So does a farm with no price beside farms that have one.
- **Below cost** is judged at each farm's own price, with the same rules as before for each kind of job.
- **When Create Invoice refuses a job** (a price below cost, or no one price), it names the farm and the product and says what to correct: the Firm quote, or the product's cost.
- **Only a farm that got a product** can raise a question about its price.
- **The price choices on the Billing tab** name each quote's farm.
- Quantities, acres, who pays and the spray rate do not change. Invoices already made do not change, and "Usage changed" compares each farm at the price it was billed.

**Which quotes count, on every field bill** (jobs, field invoices made by hand and their preview, Split Billing, blend tickets):

- Only a section marked **Firm**. Maybe and Just quoting set no price and ask nothing. Before, any sent quote counted.
- A section that **names no field** is for all of that farm's fields. Before, such a quote priced nothing.
- **After the expiry date** a line keeps its price when it was Firm by that date. Before, no price outlived the date.
- **When its season ends** a Firm price ends too: the last day is the end of the quote's own season, or its expiry date when that is later. Next season's spraying is billed at that season's Firm quote or the farm's level, and last season's quote stops nothing.
- A tank-stock job no longer waits for a pick because the customer has a quote at another price.

**Also:**

- **Split Billing**, and a blend ticket without a date of its own, read a job's quotes for the day it was sprayed, not for its planned day, as Create Invoice does.
- **Page off means off:** a sales rep whose page is switched off cannot make that field invoice straight to the database either: from a job, by hand, by Split Billing or from a blend ticket.
- **No message offers a way around the quote** when a farm's quotes stop a field invoice. It says what is wrong and whose quote to fix or resend (Mason, 2027-01-01). Typing a price bills every farm on the line at it, a rewind takes Firm off the quote, and a second invoice by hand leaves the job open to be billed again, so none of the three is suggested any more.
- **A field invoice made by hand:** the preview refuses a quote price that the save would refuse, and after a save the page says which price changed, for every farm on the invoice. A typed price is for every farm on it, and the price box says so.

**On the job page:** the price dialog says that a price set there is for everyone on the job. The bill preview says "By payer" when the farms' prices differ, and each payer's own price is in the payer list, as before.

Contract: `docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md`. Proof: `scripts/smoke/prove-farm-own-price-level-real-schema.mjs`, on a disposable database. Not verified: staging or production.
