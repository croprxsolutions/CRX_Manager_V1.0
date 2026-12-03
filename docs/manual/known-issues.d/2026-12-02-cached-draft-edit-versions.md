## 2026-12-02 — Cached app copies can save edits without a version

**Severity:** MED. **Area:** Field invoice drafts and application services. **Status:** OPEN.
**Owner:** Unassigned. **Tracked:** #2906 and #2914.

Older cached app copies omit the version when saving edits. During rollout those edits still save and skip the stale-tab check, so they can overwrite a newer save. Once all users are on the new bundle, follow up with a migration that requires a version on edits.
