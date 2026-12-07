## 2026-12-06 — Mixer tablet recipe panel: two Sol MEDs deferred

**Severity:** MED. **Area:** Field app mixer tablet (`/mixer`, still switched off). **Status:** OPEN. **Owner:** field app orchestrator (builds). **Tracked:** the mixer recipe PR (Sol round 2 on `62aaef5cd`, clean).

- **Stale acres (mr-a).** The plan totals ("10 gal for 40 ac") use the acres left from when the job list loaded. If the office changes a job's acres while the list is open, the totals are old until the mixer goes back and the list refreshes. Amount boxes stay blank and the mixer types what really went in, so nothing is taken from a total on its own. This was already true of the plan hints before the panel. Next: reload the picked jobs with the recipe when a mix starts.
- **Correction reopened mid-read (mr-b).** If a mixer cancels a correction and reopens it before the first plan read returns, the first read can unlock the rows early. Picking the planned customer product in that moment can leave it marked as a CRX substitute. The row shows "Substitute" and the office review flag catches it. Next: ignore a plan read from an earlier opening.
