## 2026-12-03 - pr-readiness names the run to re-run after a late cancel

When a body edit or `gh pr ready` starts a CI run that is then cancelled, after the same checks already
passed on the same head, `npm run pr-readiness` still counts those checks bad (GitHub reads the newest
run). It now adds a line under the checks line: `cancelled after an earlier pass (not a failure; re-run
to clear): gh run rerun <id> ...`. On 2026-12-03 #3029 (4 checks) and #2802 (12 checks) each needed
someone to dig out the cancelled run by hand. Counting is unchanged; the merge gates still decide.
