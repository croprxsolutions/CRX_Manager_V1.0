## 2026-12-26 — Mixer tablet: a new tank asks before a product goes on twice (#4649)

Screen only, no migration. Field loading is still switched off.

- **Already on this tank? It asks.** Adding a product the new tank already has shows the question a tank correction shows: "Already on this tank: 8 gal. Add more, or fix that row?" "Add more" adds a second row that counts on top. "Go to that row" adds nothing. It never blocks (Mason, 2026-12-26). Before, the second amount was saved and left stock with no question.
- It covers a product picked on an added row or in place of another product, a planned product's button, and a removed row put back. Those buttons also say "Already on this tank".
- The rows the form starts with never ask, including one product planned for two jobs on a shared tank. Mix carried in from an earlier tank is not a row on this tank and does not count.
- The question says what becomes of the row being changed if the mixer goes to the other row: one with no product yet comes off, with any amount typed in it; any other stays as it was.
- Not changed: two rows of an unplanned product from the same warehouse are still refused when a new tank is confirmed, with a message to combine them (on Mason's private findings list).

Local browser proof: `mixer-tablet.spec.ts`.
