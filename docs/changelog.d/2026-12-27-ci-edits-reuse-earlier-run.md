## 2026-12-27 — Editing a pull request's title or description no longer repeats the full CI

- Mason, 2026-12-27: yes to building this. Of the last 800 pull request runs (2026-12-17 to 2026-12-27), 320
  repeated a commit that already had a run, mostly after a title or description edit. In a sample of 80
  repeats, 58 were such edits that ran everything again, about 40 machine-minutes each.
- `scripts/classify-ci-scope.mjs` already let such an edit reuse an earlier full pass. It missed most of them:
  - The earlier run was still going. The edit now waits for it, up to 20 minutes, then falls back to full CI.
  - A newer edit was queued behind this one, or had replaced a waiting one. Only earlier runs count now, and a
    replaced run that never started a job is ignored.
  - The previous edit had itself taken the short route. The lookup now finds the older run that did the work.
  - The pull request is a draft. A green draft run now publishes `crx-draft-ci-proof-<base>-<head>`, which only
    an edit to a pull request that is still a draft may reuse.
- Unchanged: every new commit gets its own full run; marking ready or changing the base branch runs everything; any
  earlier run on that commit that failed, or was cancelled partway, blocks reuse; a lookup error or an odd value runs everything.
- The base is now bound by the proof's name alone. GitHub's run list shows the pull request as it is now, not as
  it was when the run started, and shows nothing for some runs.
- `ci-scope` gets a read-only token (`actions: read`), used only by the trusted base copy of the classifier, and a
  30-minute limit instead of 5 to leave room for the wait.
- As with every classifier change, this pull request's own runs use the base branch's old copy. The new rules start once it merges.
- Not covered: the separate `Phase 3C Trusted Base Containment` workflow still restarts on every edit.
