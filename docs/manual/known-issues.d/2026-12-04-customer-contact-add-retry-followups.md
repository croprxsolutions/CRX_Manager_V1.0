## 2026-12-04 — Customer contact Add retry recovery ends with the form

**Severity:** LOW. **Area:** Customer contacts. **Status:** LEFT BY DESIGN. **Owner:** unassigned. **Tracked:** #2973 and #2994.

Retry recovery after a lost Add reply is promised only while the original Add form remains open. After Cancel, reload or remount, the retry id is gone, so the rep checks the contact list before starting another Add. Fixing this would need the retry id stored across reloads; it was left as designed and is not planned. (The activity-history gaps and the retry wording from the earlier version of this entry are fixed, and so is the lost-reply "make primary" message from the 2026-12-10 addition: the screen now re-reads the contact and treats an already-primary contact as saved.)
