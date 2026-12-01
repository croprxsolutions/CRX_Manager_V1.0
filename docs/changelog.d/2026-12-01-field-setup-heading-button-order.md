## 2026-12-01 — Field Setup: section open/close buttons no longer wrap the heading

On Field Setup, the "FSA Numbers" and "Default Billing Splits" open/close buttons used to contain the whole section heading (block content inside a button). The button now sits inside the heading, the standard accordion structure. Looks and behaves the same (click, Enter and Space still open and close; screen readers now announce the heading and the open/closed state). The FSA button also gained `aria-expanded`. Display only; no money, stock or data change.

This closes the last open item in the known issue "Field Setup: an old tab can overwrite a newer payer note" (the note warning and Split Evenly were fixed earlier; the database-compare idea was closed as decided by Mason on 2026-12-01), so `docs/manual/known-issues.d/2026-11-25-field-setup-stale-payer-note.md` is deleted.

Still true (closed as decided): the payer-note warning is a screen-side check. If its re-read fails, or another rep saves between the re-read and the save, an older tab can still overwrite the newer note without a warning.
