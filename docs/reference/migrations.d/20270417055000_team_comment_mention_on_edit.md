**APPLIED LIVE 2026-12-10 05:01:37 UTC**, ledger version `20261210050137` carrying name `20270417055000_team_comment_mention_on_edit` (release v0.3.0; read-only ledger check 2026-12-10). Team Board #2961. SQL SHA-256 `9373c12a744cd3d27662f0a046b484dc299fb6a7798378a1fc73138eb4f29842` for `20270417055000_team_comment_mention_on_edit.sql`.

## Behavior contract

The existing Team Board post and edit paths in `CommentsSection.tsx` send profile IDs with the comment. The author or an admin can edit under the existing row policies. The database trigger `notify_on_comment_mention` now runs after a post or an update that includes `mentions` and sends the usual alert once per newly mentioned profile. A post or edit uses the signed-in user's name, or the author's name for a server write without a signed-in user, and records that person as the alert's sender (`notifications.created_by`).

An edit that keeps or removes existing mentions sends no repeat alerts. Deleted comments send none, including when one is restored in the same write. Removing someone and adding them back in a later edit alerts them again (accepted limit: the trigger compares with the previous list only). Null, malformed, and missing IDs are ignored instead of failing the save. The comment and its alerts save together. The screen no longer saves an empty mention list when the team list has not loaded, so a later edit cannot re-alert everyone.

The file first checks that only the original INSERT trigger calls the function (refusing a second edit trigger from another fix), sets a 5-second lock timeout, swaps the trigger in place with `CREATE OR REPLACE TRIGGER`, and its postflight checks the trigger events and column, the function's security definer search path, and that no API role can execute it.

Proof: `node scripts/smoke/prove-2961-comment-mention-on-edit-real-schema.mjs` in Docker (before, after, and with the INSERT-only trigger restored). Rollback: a reviewed corrective migration can restore the INSERT-only trigger and the `20260206201328_add_team_board_collaboration_features.sql` body with its fixed search path; malformed or unknown IDs and missing names would then fail the comment save again.
