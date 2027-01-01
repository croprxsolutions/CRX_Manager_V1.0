## 2026-12-25 — Split Billing shows what was sprayed and warns when a typed number differs (#3269)

**Decision (Mason, 2026-12-25):** "Warn them", chosen on a card. Split Billing shows what was sprayed beside the boxes and warns when the typed number is different; the person can still save. Product amounts work the same way. The card's example, with made-up names: 30 acres were sprayed on Smith's field and 10 on Jones's. A $100 spray fee divides $75 and $25; with Smith's planned 40 typed it divides $80 and $20.
**Why:** a warning rather than a block, his standing preference for checks in the app.
**What this forbids/implies:** the page never changes a typed number and never refuses one for being different. The numbers shown are read from the record Transfer to Invoice bills from; the page works out no amount of its own beyond the unit conversion. A field recorded at 0 acres is still refused by the save ("Leave Jones off", same day).
