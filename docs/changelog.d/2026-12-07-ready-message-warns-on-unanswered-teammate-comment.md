## 2026-12-07 - Agent tooling: a READY message warns when a teammate comment on the PR has no answer

What changed: the warning-only READY hook, `.claude/hooks/ready-claim-warning.mjs`, gets a third check. When a Claude session sends READY for a PR that has a teammate comment (usually Taha's review) with no reply carrying that comment's link, it lists each such comment and says to answer it with its link, then run `npm run -s pr-readiness -- <N>`. The message always goes through. It uses the merge gate's own `readTeammateComments`, so it agrees with `pr-readiness` and the merge gate.

Why: #1989, #3174 and #3179 each went to the merge captain without `pr-readiness`, and each came back for an unanswered Taha comment. A written rule and a brief that spelled the step out did not stop it. Mason approved a warning ("Yes, build it") in the 2026-12-07 retro.

Known gaps (accepted): same as the hook's other checks. Only the first three PR numbers in a message are checked, the teammate check runs last on its own 7 s budget (a slow GitHub may leave a later PR unchecked), a READY written only to an inbox file is not checked, and the check is silent when the comments cannot be read or are truncated.

Proof: `.claude/hooks/pr-claim-lib.test.mjs` adds five checks; the new one failed before the hook change and passes after (110 checks). A real run on 2026-12-07 against open PRs flagged #3204, #3195 and #3188 for one unanswered Taha comment each, matching `pr-readiness`, stayed silent on #3179 (answered), and took about 1.6 s.
