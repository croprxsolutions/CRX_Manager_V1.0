## 2026-12-23 — Mixer tablet: a tank correction can add a product that was left off (#4649)

No database change. Field loading is still switched off.

- The correction form lists what the jobs planned and the tank does not have, one tap each, and has the same "Add a product" row as a new tank. An added row can be removed. It needs an amount above 0, a unit and a warehouse.
- A planned product keeps its job line, so a customer's own product takes no CRX stock. It links whether it is tapped or picked from the full list.
- On a new tank too, a planned product that was removed and put back keeps its job line. Before, a customer's own product added back this way would have counted as CRX stock.
- A tank corrected to water only is fixed the same way. The office can do it on a closed job that has a correction open.
- The same product twice from one line and warehouse is now caught on the tablet, on a new tank too, where the database already refused it.
- When a save gets no reply, the message now says it may have gone through and is safe to repeat. Before, it said the correction was not saved. The typed rows stay, and the retry uses the same key.
- Cancelling a correction whose save got no reply reads the tank again. It shows the correction if it did save, and says so if it did not. Before, the next correction could be refused until the page was reloaded.
- A tank or planned product that has since been discontinued shows its name. Before, its box was blank and tapping in and out cleared it.
- The product, warehouse and remove controls in a tank row are at least 44px tall at every width.

Contract: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`. Local browser proof: `mixer-tank-correction-add.spec.ts`. `mixer-tablet.spec.ts` runs to the end again after three test fixes: stock units the database accepts, clearing both browser stores between sign-ins, and one message reworded by #4195.
