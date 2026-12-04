## 2026-12-04 - Restrict Add Inventory to active admins (#2950)

The migration checks for an active admin before looking up a retry receipt and again before creating stock. The local product-retirement browser test uses its existing admin login and seeds stock at Main Warehouse.

The focused Inventory and RPC tests pass. The real-schema proof (`node scripts/smoke/prove-manual-add-admin-only-real-schema.mjs`) replayed the full migration chain and printed MANUAL_ADD_ADMIN_ONLY_PROOF_PASS on 2026-12-04.
