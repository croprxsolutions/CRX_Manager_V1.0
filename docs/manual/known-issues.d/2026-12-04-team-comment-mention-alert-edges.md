## 2026-12-04 — Team Board comment mention alerts: four rare edge cases

**Severity:** MED. **Area:** Team Board. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2961 (Sol round 1 notes on the mention-on-edit fix).

The mention alert sent when a comment is posted or edited does not yet check four rare cases:
- a teammate who has since been deactivated can still be tagged from a page that was opened earlier;
- someone who can comment only because a linked record names them can still tag people on their own comment;
- a comment on a task deleted after the page opened can still send alerts;
- a save retried after a lost reply, with another edit in between, can alert the same person twice.
Separately, removing someone and adding them back in a later edit alerts them again (accepted).
New comments already behaved this way before #2961; the fix extended the same alert to edits.
