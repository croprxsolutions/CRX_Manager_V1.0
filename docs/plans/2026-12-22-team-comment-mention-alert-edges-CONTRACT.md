# Behavior contract: Team Board comment mention alerts, edge cases

Read at commit e0f52985f6 (origin/staging). Entry: `docs/manual/known-issues.d/2026-12-04-team-comment-mention-alert-edges.md` (removed 2026-12-23, now issue #4605, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/manual/known-issues.d/2026-12-04-team-comment-mention-alert-edges.md)).

## Facts
- Alerts come from trigger function `public.notify_mentioned_users_in_comment()` (latest body `20270417055000`; live body md5 `ebb67b7f20a6223d35b8dc14fe28752c`, read-only check 2026-12-22). It joined `profiles` without `is_active`, ignored `team_notes.deleted_at`, and let an alert-write error fail the comment save.
- Row security today: `tcomments_insert` needs only `created_by = auth.uid()`; `tcomments_select` and `tnotes_select` need only an active profile. Decision log 2026-10-23: every active staff member reads every team note. Nothing in the database or the screen ties commenting or tagging to a linked record.

## Outcome
1. A deactivated teammate gets no alert. This also settles "an alert to someone who cannot open the task": every active profile can open every task, and a deactivated one can open none, so the active check is the whole rule.
2. A new or edited comment on a deleted task saves and alerts nobody.
3. A failure while writing alerts is logged as a warning and never fails the comment save.
4. Unchanged: new comments alert each mention once; edits alert only newly added people; removing and re-adding someone alerts again (accepted).
Smallest change: replace the one function body (no table, trigger, grant or signature change). Files: one migration, its record, a proof script.

## Not built (left in the known-issues entry)
- **Linked-record commenters tagging people:** no written rule says they may not, and the database lets every signed-in user comment and tag anywhere. Needs Mason's business answer.
- **Retry after a lost reply with another edit in between:** the database sees a retried save as "added again" and cannot tell it from remove-and-re-add (which must alert). Telling them apart needs a per-save token or a record of alerts sent, a new table or column for a rare duplicate alert.

## Proof cases (local Docker, full migration chain)
- Active teammate on a new comment: one alert. Edit adds a person: only that person. Unchanged list: nobody. Remove then re-add: alerts again.
- Deactivated teammate mentioned alongside an active one: only the active one alerted; comment saved.
- Comment (new and edited) on a deleted task: saved, nobody alerted; a task deleted after the comment silences later edits; restored, alerts work again.
- Alert insert forced to fail: comment and edit still save. Each of these fails on the old body (before run).
- Preflight refuses any other function body; postflight checks body, search path, no API role can execute.

## Open business decision (not built)
When someone can comment only because a linked record names them, should they be able to tag colleagues? Recommended: yes, leave as is, because the board is visible to all staff and the same people can already comment and read everything.

## Accepted limits
- A skipped alert (write failure) leaves only a server warning and is not resent; the comment keeps its mentions.
- Someone tagged while the task was deleted or while deactivated is not alerted on restore or reactivation (remove and re-tag).
- The poster's own active status is not checked (pre-existing; posting needs only a signed-in user): logged in the entry.
- A task deleted at the very same moment a comment is saved can still let one alert out (the deleted check is an unlocked read). Locking the task row on every comment would slow the board for a harmless stray alert.
