## 2026-12-04 — Three Product editors still have stale-save limits

**Severity:** LOW. **Area:** Product editing. **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #2953.

Product Detail's stale-save check protects current versions of that screen. Three related gaps remain for separate work:

- A browser tab still running an older app version keeps sending every detail field until the user reloads it. Only a server-side guard can protect that older client.
- The existing `sync_product_use_timings` trigger reorders timings on every product update. A grouped size save can then be refused by `guard_product_parent_values` when the timing order differs.
- Products list inline editing and Label Data Quality still write product fields without a stale-value check. They can overwrite a newer value when the same field changed after those screens loaded.
