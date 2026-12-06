## 2026-12-04 — Customer contact Add retry follow-ups

**Severity:** MED. **Area:** Customer contacts. **Status:** OPEN. **Owner:** unassigned. **Tracked:** #2973 and #2994.

The existing #2973 promotion flow has two activity-history gaps. If an Add inserts a contact but promotion fails, Cancel leaves the saved contact without a `contact_added` entry. When retry recovery finds saved details that differ, the rep can edit them; a later Save logs only `contact_updated`, with no `contact_added` entry.

Recovery is promised only while the original Add form remains open. After Cancel, reload or remount, the rep checks the contact list before starting another Add.

The #2973 retry after a lost promotion reply still uses legacy wording. Follow up on the message so it explains the saved contact and the outstanding promotion clearly.
