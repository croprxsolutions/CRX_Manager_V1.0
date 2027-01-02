## 2026-12-22 - PR readiness warns when a plan contract records no challenge

`plan-contract` asks for one cold challenge from the other model before a risky change is built, but nothing checked it. In the newest 40 contract files on staging, 19 never mention one (a text search, so some may have run without a record). Mason approved this warning on 2026-12-22.

- `scripts/pr-readiness.mjs`: for a PR into staging that changes a `docs/plans/*contract*.md` file with no recorded challenge, or one marked skipped, it prints `plan challenge: WARNING`. It is a warning only: exit codes, the merge gates and every hook are unchanged.
- `plan-contract.md`: the challenge result now goes under a `## Challenge` heading, and a change that lets staff cancel, delete, void or close a record must list and try every server function that still takes the record afterwards.
- Known gaps: it looks for the word, so a passing mention counts; a contract written inside another plan, or no contract at all, is not seen.
