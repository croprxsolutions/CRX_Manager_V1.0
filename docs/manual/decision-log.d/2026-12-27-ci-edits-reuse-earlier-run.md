## 2026-12-27 — A title or description edit reuses the CI run on the same commit

**Decision (Mason, 2026-12-27, in session):** "yes, build the fix and open the PR", to stopping title and description edits from repeating the full CI.
**Why:** the 2026-08-27 shortcut (#510) gave up when the earlier run was still going, when another edit was queued, when the previous edit had taken the shortcut, or when the PR was a draft. Edits then repeated about 40 machine-minutes of tests on unchanged code and held places in the 20-job queue.
**What this forbids/implies:** this replaces the #510 rule that a newer green run without its own proof blocks an older full pass. The proof must still match the exact base and head, and any earlier run on that commit that failed or was cancelled partway still forces full CI. A draft pass is reusable only while the PR is a draft. New commits, marking ready and base changes always run everything.
