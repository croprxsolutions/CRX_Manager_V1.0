**LOCAL CANDIDATE — NOT APPLIED.** `20270415150000_require_active_team_workload_caller.sql` (SQL sha256: `8afb871fbefd1674db850781b03b6bade0169cafc692d37fedab6422ee8f6f9d`) requires an active profile to read the Team Board workload summary (#2962) and sends mention alerts for new recipients on comment edits (#2961).

Active callers keep the existing workload fields and Chicago date calculations. `get_team_workload()` denies calls without a user JWT for an active profile, including bare `service_role` calls, even though its execute grants are preserved. The workload check in `scripts/smoke/prove-ki18-batch2-chicago-boards-real-schema.mjs:348` must run with an active user's JWT subject, which the script currently sets in its session helper.

After merge, update the `get_team_workload` entry in `docs/reference/rpc-functions.md` to document the active-profile requirement.

Comment inserts skip self-mentions and deduplicate recipients while keeping the original title, message and link to the parent note. Only an active editor's actual mention changes on an undeleted comment and note can send alerts. Edits skip the comment author and editor. Both paths require an existing, active recipient profile and ignore malformed UUIDs. The notification records the comment author as sender on insert and the signed-in editor on update.

The existing notification relationship fields hold the note ID used by both inbox screens. `team_comment_mention_receipts` records the comment, recipient and notification ID in the same transaction as the alert. Its unique comment-and-recipient key prevents a second alert after removing and re-adding a mention, even if the inbox notification was dismissed. The update trigger uses the note and author from before the edit to find the original comment creation audit snapshot for recipients alerted by the old insert-only trigger. A legacy alert can be sent again if the original audit row is missing or a prior edit already changed the note or author. No historical notification rows are rewritten.

A corrective migration can restore the prior definition from `20261204110000_ki18_batch2_chicago_boards.sql`. Restoring that body reopens access to inactive accounts.

To revert #2961, a corrective migration can drop `notify_on_comment_mention_update` and restore the notification function from `20260206201328_add_team_board_collaboration_features.sql`, retaining the later search path and execute restrictions. Keep the receipt table and its history.
