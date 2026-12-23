## 2026-12-22 - Safe-save rollout, Inventory page, database part

- `20270501230000_safe_save_inventory_operations.sql` (not applied when written) lets the "did my save happen?" lookup answer for three more saves: adding stock, releasing a hold and deleting an inventory item. Their receipts are kept for 30 days instead of 24 hours, so the same request repeated later returns the first answer.
- Adding stock now also returns the new row's id. What each of the three does, and who may do it, is unchanged.
- The saves the lookup covers are now one list, `_safe_save_id_field`, that later batches extend.
- No screen changes yet. The Inventory page starts using it in the next pull request.
- Proof: `scripts/smoke/prove-safe-save-inventory-operations-real-schema.mjs`. Contract: `docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md`.
