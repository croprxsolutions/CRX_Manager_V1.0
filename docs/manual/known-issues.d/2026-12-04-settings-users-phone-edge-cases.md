## 2026-12-04 — Settings → Users: rare phone and version edge cases left after the stale-save fix

**Severity:** LOW. **Area:** Settings → Users. **Status:** OPEN. **Owner:** unassigned. **Tracked:** #2997.

Sol's review of the Settings → Users stale-save fix (#2975, #2980) left three narrow cases, deferred to the follow-up that makes the profile timestamp required:

- A stored phone made only of spaces (old data) shows as blank in the edit form, so the form cannot clear it in one save; the admin sees a blank phone either way.
- The server's blank-phone rule strips spaces, tabs and line breaks, while the browser's trim also strips other Unicode spaces. Only an old cached app sending an unusual space character could store it.
- A profile whose timestamp was ever set to "infinity" by hand would no longer advance its version, so the stale check could not tell two saves apart. No app path writes such a value.
