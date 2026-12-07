## 2026-12-07 — Browser walkthrough no longer refuses proof because files were only read

**Cause.** Windows reports a "change" event when a program merely reads a file, or lists a folder,
whose last-access time is over about an hour old. The walkthrough watcher counted that as an edit, so the
first run on a checkout often ended in "checkout changed" after Playwright passed, and the second run,
with fresh access times, recorded proof.

**Change** (`scripts/local-app/checkout-revision.mjs`):
- A "change" event counts only when a file's modified or change time differs from the start of the run. Folder
  "change" events are skipped: anything added, removed or renamed inside sends its own "rename" event.
- The refusal now names the path and whether the file watcher or the dropped-event recheck found it.

Edits, edit-then-restore, additions, removals and commit changes still refuse. The recheck used when Windows
drops watcher events is unchanged, so an ignored file created beside tracked files can still trip it; the
message now names that folder.
