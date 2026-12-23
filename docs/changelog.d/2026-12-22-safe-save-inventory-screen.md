## 2026-12-22 - Safe-save rollout, Inventory page: Add, Release and Delete survive a lost reply

- Adding inventory, releasing a hold and deleting an inventory item now go through the shared safe-save piece. When the reply is lost, the page asks the database whether the save happened. If it still cannot tell, it says so and offers **Try again**, which sends the same request and cannot save twice.
- The Add window: an answer that arrives after the window was closed and opened again for another product no longer closes or clears the new form (#4334). If the item was added and someone has deleted it since, the page says so instead of bringing the stock back.
- Release and Delete show one line each at the top of the page until they are settled, so nothing is lost when the list reloads or the panel is collapsed.
- The delete question now names the product, the quantity and the location. An unclear delete checks the quantity again before it repeats, and does not repeat if the quantity changed.
- Needs `20270501230000_safe_save_inventory_operations.sql` live first.
- Proof: `src/pages/InventoryPage.safeSave.test.tsx` and `scripts/local-app/e2e/safe-save-inventory.spec.ts`. Contract: `docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md`.
