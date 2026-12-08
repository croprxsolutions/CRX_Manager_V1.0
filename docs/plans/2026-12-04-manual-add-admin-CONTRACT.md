# Add Inventory authorization (#2950)

Mason’s decision is to require an active administrator for Add Inventory. The Inventory page already offers Add Inventory to admins. The database will check the signed-in profile immediately after authenticating and binding the actor, before consulting a retry receipt. The private implementation will also require an active admin. Both checks will use the same refusal as Adjust Inventory.

One migration replaces the two definitions without changing their interfaces, ownership, or grants. Existing stock, stock history, and saved receipts remain in place. An active admin retry with the same actor and request returns the original result once the receipt exists. A caller who loses admin access loses access to replays as well as new adds. The existing warehouse and whole-item rules still determine what an authorized caller can write.

The disposable schema proof will confirm that an active sales rep could add before the change. After the change it will check fresh and previously used rep keys, a rep request that would fail receipt matching, an inactive admin, and an active admin’s add and exact retry. It will compare stock, ledger entries, and receipt counts. The migration will check the database definitions and grants and accept an exact re-run.

The deployed screen already uses the same database call. This task ends at a local commit. Rollback, if later needed, is a reviewed forward migration restoring the two pinned previous definitions.
