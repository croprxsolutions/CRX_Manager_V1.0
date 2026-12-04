# Issue #2955: virtual inventory threshold edits

## Outcome and authority

Keep reorder point and minimum stock visible to the same readers as today. Admins can edit them only when the row has a real inventory record. Virtual rows show a short “No stock record yet. Use Add Inventory first.” hint. Keep the current admin-only editing control and the existing `inventory.update` path for real rows.

`InventoryPage.tsx` creates a `virtual-<product_id>` id when `get_inventory_position` has no `inventory_id`. The page performs direct updates to `inventory` for real IDs and checks the result with `checkMutationResult`. This change adds no database, RPC, RLS, role, or stored-value change. It narrows the screen action to records that exist, as requested in issue #2955.

Expected code and proof files: `src/pages/InventoryPage.tsx`, `src/pages/InventoryPage.productIdentity.test.tsx`. The existing `EditableColumn.editRender(row, ...)` callback is the row-aware table mechanism; use it to render the normal number input for real rows and read-only hint for virtual rows. No new table API is needed.

## State and failure

- Before any update, reject the entire submitted batch if any changed row id starts with `virtual-`. Resolve names by the row id, then by the product id carried in the virtual id (the product may have gained a stock record since the edit began); for unresolved names, give the count. Show a plain, page-composed error toast and throw before the existing sanitized-error path, so the message stays intact and the table retains edit mode and dirty values.
- A refused batch performs zero writes, including when real-row edits precede a virtual-row edit in the submitted map.
- With only real rows, keep the current update fields and error checks. After every `.update(...).select()` succeeds, use the submitted row count in both the success toast and activity log. The virtual-row preflight leaves only real IDs; each update filters by the inventory primary key, and `checkMutationResult` refuses errors and empty results.
- No stock row is created or modified by the refusal. Existing app versions remain schema-compatible. Until a user's tab loads the updated screen, an older client can still update the real rows in a mixed batch, skip virtual rows, and report success.
- Retry timing, multi-user concurrency, role grants, and undo/history are unchanged. No new server operation or external side effect is introduced.

## Proof cases

- When an admin edits a virtual row, both threshold cells contain no number input and show the hint; a real row still has accessible number inputs with minimum 0 and step 1, and clearing one sends `null`. Prove in the rendered Inventory page test by editing and saving the real-row controls.
- When a submitted batch contains a real-row change followed by stale virtual IDs (one now matching a real row by product id, one missing), then the page refuses before any `.update`, names the current product and gives the missing-product count in an error toast, and throws so edit mode and dirty input remain. Prove through the rendered save button with a test-only injected stale payload.
- When a submitted batch contains only one real row and its update returns one row, then it updates once, shows “Updated 1 inventory item(s)”, and logs a count of 1. Prove through the rendered number input and mocked Supabase response.

## Open business decisions

None. Mason specified the virtual-row restriction and the “Add Inventory first” guidance in issue #2955.
