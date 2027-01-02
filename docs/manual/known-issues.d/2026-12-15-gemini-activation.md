## 2026-12-15 — Verify Gemini review scope before activation

**Severity:** LOW. **Area:** Review automation. **Status:** OPEN.
**Owner:** Mason (pilot owner).

The settings file controls what happens when a pull request opens. A later
edit could turn automatic reviews back on. The PR readiness self-test now
checks the four disabled open-event options and disabled persistent memory.
Confirm the settings on both base branches before enabling
the service. The default branch requires a human release.

Test one ready staging PR first. Verify the request works, the review refers
to the current commit, and drafts and other targets stay quiet. Keep bulk
requests off if any of those checks are inconclusive.

Agents enforce investigation by inspecting the original feedback before
merging. The merge guard does not enforce it. A summary can contain no
findings, so the report flags it for inspection without blocking on its presence.

Pilot results for the first 50 eligible PRs after activation are pending.
Record the PR links and aggregate outcomes here. Use only public-safe
counts and keep billing details private.
