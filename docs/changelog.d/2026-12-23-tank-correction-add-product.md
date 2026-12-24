## 2026-12-23 — Mixer tablet: a tank correction can add a product that was left off (#4649)

No database change. Field loading is still switched off.

- The correction form has a button for each planned product that is not on the tank. Its row keeps its job line, so a customer's own product takes no CRX stock.
- "Add a product that was not planned" adds CRX stock nobody planned. Its list leaves out products that are planned or already on the tank.
- An added product needs an amount above 0, a unit and a warehouse, and can be removed. A saved row removed by mistake can be put back with one tap.
- If a job's plan cannot be read, nothing can be added, but amounts can still be corrected. The office can add on a closed job that has a correction open.
- A tank corrected to water only is fixed the same way.
- On a new tank, a planned product that was removed can be put back with one tap, as its own job line.
- When a save gets no reply, or a gateway error, the message says it may have gone through and is safe to repeat. Before, it said the correction was not saved. The typed rows stay, and the retry uses the same key.
- Cancelling such a correction reads the tank again and shows it as it is now. After a plain refusal, Cancel closes at once.
- A repeated save whose tank cannot be read afterwards returns to the job list. Before, it could show an older version of the tank.
- A product on a tank that has since been discontinued shows its name. Before, its box was blank and tapping in and out cleared it.
- The product, warehouse and remove controls in a tank row are at least 44px tall at every width.

Contract: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`. Local browser proof: `mixer-tank-correction-add.spec.ts`. `mixer-tablet.spec.ts` runs to the end again after four test fixes: stock units the database accepts, clearing both browser stores between sign-ins, one message reworded by #4195, and waiting for a save instead of the last one's message.
