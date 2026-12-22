## 2026-12-04 — Team Board comment mention alerts: rare edge cases left

**Severity:** LOW. **Area:** Team Board. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2961 (Sol round 1 notes on the mention-on-edit fix).

Migration `20270430110000` (unapplied until it ships) stops alerts to deactivated teammates and for deleted tasks, and an alert-writing problem no longer blocks the save (it leaves a server warning, and that alert is not resent). Rare cases that remain:
- a save retried after a lost reply, with another edit in between, can alert the same person twice. The database cannot tell this from removing someone and adding them back later (which must alert again, accepted). Telling them apart needs a per-save token or a table of alerts sent: a rare duplicate alert does not justify that yet;
- someone who can comment only because a linked record names them can still tag people. No written rule says they may not (every active staff member reads and comments on every note, decision 2026-10-23). Open business question for Mason: should they be able to tag? Recommended: yes, leave as is;
- someone tagged while a task was deleted, or while they were deactivated, is not alerted when the task is restored or they return; they need to be removed and tagged again (accepted by design);
- the alert does not check that the person posting the comment is still active; the comment form accepts a post from a signed-in deactivated user. Fixing it means requiring an active profile on posting (a separate permission change).

Found by the final review on the fix above, all in code it did not change (Team Board comment form, `CommentsSection.tsx`):
- tagging an active commission-service profile that cannot sign in still creates an alert nobody can open;
- text typed while a post is saving is cleared when that post succeeds, and cancelling one edit then starting another can lose the second draft when the first save returns;
- a retried post or edit after a lost reply can post or alert twice, or overwrite an edit made in between (the retry case above, from the screen side);
- a comment sent before the team list loads saves without tagging anyone;
- when several teammates share a name prefix, the first match is tagged silently.
