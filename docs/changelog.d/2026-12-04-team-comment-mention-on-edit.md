## 2026-12-04 - Team Board: an @mention added by editing a comment notifies (#2961)

Editing a Team Board comment to tag a teammate now sends that teammate the usual "You were mentioned" notification, showing who sent it. Only people newly added by the edit are notified; people already mentioned are not notified again. Saving an edit before the team list has loaded keeps the comment's existing mentions instead of clearing them. Migration `20270417055000_team_comment_mention_on_edit` is a local candidate and has not been applied.
