## 2026-12-04 — Product Detail has scoped stale-save limits

**Severity:** LOW. **Area:** Product editing. **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #2953.

Product Detail's stale-save check protects current versions of that screen for matched identity and label fields. Only `product_name`, `category`, `sku`, `epa_registration`, `vendor` and `manufacturer` are trimmed before comparison; other fields compare as entered, with an empty input equal to a stored blank (null), so clearing a field that was already blank sends nothing. Its accepted last-save-wins fields are `notes`, `internal_notes`, `quoting_notes`, `container_size`, `max_label_rate` and `max_label_rate_unit`. A grouped size's signal-word/RUP check uses the size's own EPA, not its parent's.

Related gaps remain for separate work:

- A browser tab still running an older app version keeps sending every detail field until the user reloads it. Only a server-side guard can protect that older client.
- The existing `sync_product_use_timings` trigger reorders timings on every product update. A grouped size save can then be refused by `guard_product_parent_values` when the timing order differs.
- Products list inline editing and Label Data Quality still write product fields without a stale-value check. They can overwrite a newer value when the same field changed after those screens loaded.
