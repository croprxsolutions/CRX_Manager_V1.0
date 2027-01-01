## 2027-01-01 - Chemical cost and price on a job are typed in dollars (#4516)

- **Job page:** a chemical line's Cost and Price boxes take dollars, such as `27` or `27.50`. They took whole cents, so `27.00` meant 27 cents. Whole cents are still what is stored, totalled and billed.
- Text that is not a dollar amount stays in the box with the reason, makes the job total unknown, and stops the save and "Save as recipe" until it is fixed.
- A missing cost or price shows its job total as unknown, also on a finished job's sprayed and planned totals. It counted as $0.
- A price 10 or more times above or below the product's catalog price shows a note to everyone who sees prices. It never stops a save.
- **Tank-stock jobs:** the admin note on a $0 or below-cost price says what field billing will do with it. Ordinary jobs keep their note.

Screens only, no migration. Proof: `scripts/local-app/e2e/job-dollar-prices.spec.ts`.
