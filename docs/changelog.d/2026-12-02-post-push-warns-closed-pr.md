## 2026-12-02 - the post-push warning also flags a push to a closed or merged PR's branch

- `.claude/hooks/post-push-dirty-warning.mjs`: when `gh pr view` for the pushed branch answers `CLOSED` or `MERGED`, it adds "PR #N is closed/merged; this push reaches no open PR. Open a new PR for these commits." It still only warns, never blocks, and stays silent on any gh error or when the branch has no PR. A branch with a newer open PR is unaffected (`gh pr view` prefers the open one).
- Why: a checker fix pushed to closed PR #2853's branch went unseen until it was re-opened as #2877 (retro, Mason, 2026-12-02).
- Proof: `node .claude/hooks/hook-router.test.mjs` (164 assertions); the origin/staging version of the hook stays silent on the new closed and merged cases; the new version, run against live GitHub, warns for #2853 (closed) and #2877 (merged) and stays silent for an open PR's branch.
