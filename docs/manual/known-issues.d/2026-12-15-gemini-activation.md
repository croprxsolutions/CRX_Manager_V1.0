## 2026-12-15 — Verify Gemini review scope before activation

**Severity:** LOW. **Area:** Review automation. **Status:** OPEN.
**Owner:** Mason (pilot owner).

The settings file controls what happens when a pull request opens. A later
edit could turn automatic reviews back on. Add a regression check for the
four disabled open-event options and disabled persistent memory with the
staging requester. Confirm the settings on both base branches before enabling
the service. The default branch requires a human release.

Test one ready staging PR first. Verify the request works, the review refers
to the current commit, and drafts and other targets stay quiet. Keep bulk
requests off if any of those checks are inconclusive.
