## 2026-12-11 - Agent tooling: Sol round-6 stop can be unlocked before a PR exists

What changed: the Sol round-6 stop in `scripts/write-codex-push-proof.mjs` still needs a decision-log entry dated today (Central) or later with a `**Decision (Mason, …)` line. With an open PR it must name that PR, as before. With no PR yet, the entry's `## ` heading may instead name exactly one `#<n>`, the open issue the branch fixes, and the entry must name the exact branch in backticks (`verifiedPreprIssue()`). It refuses on a detached head, while any open PR uses the branch, or unless GitHub confirms `#<n>` is an open issue and not a pull request. Issue numbers in the entry body never count. The round count, the exact-head Sol proof and the PR path are unchanged.

Why: a money or migration branch needs a clean Sol proof before its PR can open, so a branch at round 6 with no PR could never name one and was stuck (#3330, Mason 2026-12-11).

Proof: new cases in `scripts/write-codex-push-proof.test.mjs` cover a stale entry, a missing Mason decision line, another branch, a branch prefix, a detached head, a body-only or second issue number, a closed issue, a pull-request number, an open PR on the branch and unreadable GitHub answers.
