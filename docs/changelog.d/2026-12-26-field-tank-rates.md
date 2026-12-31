## 2026-12-26 — Applied tab: a tank not accounted for now says what the rate was if all of it went on

New migration `20270504220000_field_tank_rates.sql` (local candidate, not applied anywhere). Field loading is still switched off.

- Before, a tank that ran dry while its gallons per acre used only part of it said "35% of this tank was neither sprayed nor recorded as left over." It now also says, for each pass and product: "The spray record says 0.13 gal per acre. If the whole tank went on its acres it was 0.2. Check the gallons per acre."
- When only the higher rate is over the label maximum, the tank and the Label rates list both say so. Before, there was no label warning at all. The higher rate leaves out leftover that was recorded, and counts mix carried in.
- When a pass used two tanks, only the one that was not accounted for is raised, and its rate is named as the tank's. While a correction is open the message speaks of the pass as entered now, not of the spray record.
- It is information only (Mason, 2026-12-26: warn, still let them close). The job closes as before, and the filed record, the bill, stock and label notes are unchanged.
- A page and database of different ages work together: without the new list the screen shows the tank's own message.

Contract: `docs/plans/2026-12-26-field-tank-rates-CONTRACT.md`. Proof: `prove-field-tank-rates-real-schema.mjs`. Undo: `field-tank-rates-reverse.sql`.
