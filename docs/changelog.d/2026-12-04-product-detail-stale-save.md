## 2026-12-04 — Product Detail limits saves to fields changed since load

Product Detail now sends only detail fields changed since the page loaded and refuses a conflicting edit to matched identity or label fields. Only `product_name`, `category`, `sku`, `epa_registration`, `vendor` and `manufacturer` are trimmed before comparison; other text compares as typed. The accepted last-save-wins fields are `notes`, `internal_notes`, `quoting_notes`, `container_size`, `max_label_rate` and `max_label_rate_unit`. A grouped size's signal-word/RUP check uses its own EPA number, not its parent's. Empty normalized edits make no request or update activity entry. If the save succeeds but its follow-up read fails, the page tells the user to reload before another change.

This is a screen-only change with no migration. Other stale-save limits are recorded in `docs/manual/known-issues.d/2026-12-04-product-detail-stale-save-followups.md`.
