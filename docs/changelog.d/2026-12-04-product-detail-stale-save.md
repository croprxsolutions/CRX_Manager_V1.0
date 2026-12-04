## 2026-12-04 — Product Detail protects changed fields from stale saves

Product Detail now sends only non-pricing details changed since the page loaded. It refuses a save when a changed identity or label field no longer matches the loaded value, while leaving newer values in unrelated fields intact. Empty normalized edits make no request and do not create an update activity entry. Pricing version checks, database rules and the existing reload message remain in place.

This is a screen-only change with no migration. Related limits are recorded in `docs/manual/known-issues.d/2026-12-04-product-detail-stale-save-followups.md`.
