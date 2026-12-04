# Cycle count reviewed revision

Fixes #2949. A line save can acknowledge only its own revision. If another change is missing from the sequence the screen has seen, Complete refreshes the quantities and requires a second click. This is Mason's rule from the issue brief.

The current `update_cycle_count_item` body in `20270203120000_inventory_edge_cases_1942.sql` locks the count, updates one row by primary key, and reads the resulting revision while holding the lock. `20260831235900_serialize_gauntlet_write_boundaries.sql` defines the row trigger that adds exactly one. Later guards validate the quantity or fire on other columns. A retry returns the original receipt. The screen uses the existing receipt and treats an equal, older or missing revision as no new acknowledgement. The fix is client-side.

An admin can complete an in-progress count. The server checks the actor, count status and expected revision at completion. The screen tracks its own acknowledged revisions for the current visit and advances only through a contiguous sequence. A full refresh replaces the baseline and clears previous acknowledgements. The current visit owns the displayed rows. When Complete waits for a draft to save, it retires that draft on success so the refreshed value is visible.

- When another tab changes A from 10 to 100 and this tab saves B, the real component shows 100 after the first Complete click without sending the completion RPC. The second click sends the refreshed revision.
- When this tab saves one or two lines and there is no intervening write, the first Complete click sends the latest revision. Reverse the reply order to prove the same outcome.
- When a save reports the reviewed revision without a new bump, the first Complete click can still proceed. When an older visit's acknowledgement arrives after reopening, it cannot move the new baseline or paint over the reopened rows.
- When another tab changes a line that this tab had autosaved, Complete displays the refreshed quantity even if the input still holds the local draft.

Exercise the component locally with controlled RPC responses and verify the database assumptions against the checked-out SQL. Any later live verification uses test data in an isolated environment.
- When a retry replays an older receipt (its revision is below the rows already shown), the screen does not treat the entry as saved: it marks the line not saved, says it could not confirm the entry, and blocks Complete until the quantity is re-entered with a fresh key.

## Settled for Luna

- The fix is client-only. `update_cycle_count_item` adds exactly one revision per save under the count lock, and `complete_cycle_count` still enforces `p_expected_item_revision` on the server, so a stale screen can never complete; the client logic only decides whether a refresh and second click are needed.
- A lost reply or a post-commit client error leaves a gap until Complete: the first click then refreshes and asks for a second click. That is safe and accepted.
- After a refused older replay the rows are not refreshed until Complete. The line is marked not saved and Complete is blocked, so nothing stale can be applied.
- The acknowledged-revision set is shared across counts, but every reply from an older detail visit is dropped before it is read, and closing the modal saves pending drafts during that visit.
