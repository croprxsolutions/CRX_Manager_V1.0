## 2026-12-22 - Team Board mention alerts skip deactivated teammates and deleted tasks

Migration `20270430020300_team_comment_mention_alert_edges.sql` (unapplied): a teammate who has been deactivated no longer gets a mention alert, a comment on a deleted task sends none, and a problem writing alerts no longer stops the comment from saving. Normal alerts on new and edited comments are unchanged. Two rarer cases stay logged in `docs/manual/known-issues.d/2026-12-04-team-comment-mention-alert-edges.md` (a retried save double-alerting, and the linked-record tagging question).
