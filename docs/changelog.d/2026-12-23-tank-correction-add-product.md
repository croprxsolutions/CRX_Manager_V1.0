## 2026-12-23 — Mixer tablet: a tank correction can add a product that was left off (#4649)

New migration `20270504210000_tank_correction_keeps_saved_rows.sql` (not applied anywhere live). It goes first, then the screen. Field loading is still switched off.

- **Already on the tank? It asks.** "Already on this tank: 7 gal. Add more, or fix that row?" The mixer can add more or go to that row (Mason, 2026-12-25). It covers every way of adding a product in a correction, and never blocks.
- **Each saved row keeps its planned line, supplier and warehouse** when a tank is corrected, even if the warehouse has closed or either was renamed. Before, correcting any row of a tank after a warehouse was renamed moved stock from the old name to the new one. A second row of the same product is filed as itself. Before, the database matched rows by product, so one row could take another's supplier, or the correction was refused.

- The correction form has a button for each planned product that no row stands for. Its row keeps its job line, so a customer's own product takes no CRX stock.
- "Add a product that was not planned" adds CRX stock nobody planned.
- An added product needs an amount above 0, a unit and a warehouse, and can be removed. A saved row removed by mistake can be put back with one tap.
- If a job's plan cannot be read, no product can be added or changed, but amounts can still be corrected. Before, a failed read could block the whole correction. The office can add on a closed job that has a correction open.
- A tank corrected to water only is fixed the same way.
- On a new tank, a product it started with can be put back with one tap as it was proposed, with the last tank's warehouse if it came from there. A row the mixer added there and removed is added again from its button.
- When a save gets no reply, or a gateway error, the message says it may have gone through and is safe to repeat. Before, it said the correction was not saved. The typed rows stay, and the retry uses the same key.
- When a correction may or may not be on the tank (it was refused because the tank had changed, or refused or cancelled after no reply), the tablet reads the tank again and shows it as it is now, with "What you typed" beside it until a correction is saved or the mixer dismisses it. It does not say what became of an earlier try: the mixer compares the two. After a plain refusal of a first try the form stays open, and Cancel closes it at once.
- A repeated save whose tank cannot be read afterwards returns to the job list. Before, it could show an older version of the tank.
- A product on a tank that has since been discontinued shows its name and "not in the product list". Before, its box was blank and tapping in and out cleared it. Other rows cannot pick it.
- A retry that is refused after a save with no reply no longer says "Nothing was saved", for a correction, a new tank or a leftover. For a new tank the tablet reads the tank and says whether the earlier try was saved, or that it is not known.
- A row's product and warehouse boxes always show what is sent. A row is not saved while either shows nothing.
- A saved row given another product counts as a new row: more than 0, and an open warehouse. Setting it back to the planned product brings back its line, supplier and warehouse, on a closed job too.
- A tablet opened before the update, or one showing an older answer, is told to reload when its rows cannot be matched for certain. Nothing is saved half-matched.
- The "Already on this tank" question says what becomes of the row being changed if the mixer goes to the other row: an added one comes off and can be put back, a saved one stays or goes back to how it was saved. Nothing the mixer was changing is saved unseen.
- Two rows of one product for one job show the rate each was planned at, and a substitute names the planned product it stands for.
- A closed job whose plan has nothing on it takes a product that was not planned.
- An added row taken off can be put back as it was typed, also when no product was picked yet. When a substitute is taken off, its planned product has its button again.
- The next tank starts without a unit when the last one held a product on two rows in different units.
- The product, warehouse and remove controls in a tank row are at least 44px tall at every width.

Contract: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`. Database proof: `prove-field-tank-correction-rows-real-schema.mjs`. Local browser proof: `mixer-tank-correction-add.spec.ts`. `mixer-tablet.spec.ts` runs to the end again after four test fixes: stock units the database accepts, clearing both browser stores between sign-ins, one message reworded by #4195, and waiting for a save instead of the last one's message.
