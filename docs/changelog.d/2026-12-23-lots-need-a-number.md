## 2026-12-23 - The lot editor refuses a row without a lot number (#4013)

- **Before:** Save left out any row whose lot number was blank. A new row with only a quantity was lost, and a saved lot whose number was cleared was deleted. The screen still said "Saved", and Lot Trace could miss the application.
- **Now:** Save refuses, names each product, marks each row, and keeps what was typed. A new row nobody filled in is still ignored. The trash button is the way to delete a saved lot.
- A half-typed quantity (such as "1e") is refused instead of being saved as empty.
- Clearing a saved lot's number and typing it back keeps its link to the receipt it came from, and never gives it a receipt it did not have.
- Screen only: `src/components/LotsEditorModal.tsx`. No database change.
