## 2026-12-15 - Gemini staging review request workflow (opt-in per PR)

New `.github/workflows/gemini-staging.yml` and `.github/scripts/gemini-staging.mjs` post the fixed comment
`/gemini review`, followed on a second line by an HTML marker naming the pull request and its head commit,
at most once per head on an open, ready pull request into `staging` in this repository. Drafts, other bases,
fork heads, release back-merges (head `main`) and `[HOLD FOR MASON]` titles are skipped.

Strictly opt-in (Mason, 2026-12-20): nothing runs on its own. There is no schedule, no CI-triggered run and no
on/off variable. A request happens only when a person adds the label `needs-gemini` to the pull request, or runs
the manual one-PR dispatch. Later pushes are never asked: add the label again to ask about the new commit.
Adding the label again on a commit that was already asked or reviewed posts nothing. Gemini stays advisory and is
never a required check.

The label run uses `pull_request_target` (`labeled` only), so it runs staging's trusted copy of the workflow and
script, never checks out the pull request's code and uses no secrets. The manual run works only from `main`. The
script refuses any real (non-dry) run unless it is inside this repository's workflow on the matching branch
(`main` for the manual run, `staging` for the label run, via `GITHUB_WORKFLOW_REF`); offline tests and a local
`--dry-run` still work, and a dry run against another repository is refused. Because the label run reads the
workflow from `staging`, the label only works once this file is on `staging`.

Token: `issues: write` for the one REST comment; `contents` and `pull-requests` are read only, and there is
no other write permission (Mason, 2026-12-15). If GitHub refuses the comment with these permissions (as it did
for taha-ready on 2026-11-24), the run fails red, posts nothing and does not widen anything.

Deduping: a comment with the marker for this exact pull request and head means already asked. A Gemini review
of that exact head means already reviewed; a late review of an older head does not count. An unmarked
`/gemini review` (typed by a person) counts as asked unless it is older than the head commit's committer date.
Incomplete data (an unreadable comment, review author or date) means that pull request is skipped.

Before posting it re-reads the pull request; a push, draft flip, retarget or hold in between means no comment.
Reads retry at most three times with a 60-second limit per call; the comment is tried once per run, so a late or
lost reply is never re-posted (the next run sees the marker). It never waits for or assumes Gemini's answer.

Removed in this revision (earlier drafts had them): the 15-minute catch-up, the CI-start and CI-end runs and the
repository variable `GEMINI_STAGING_AUTO`.

Proof: `node --test .github/scripts/gemini-staging.test.mjs` passes 20 tests with a fake GitHub, including the
exact token permissions, the three triggers only (no schedule, no `workflow_run`, no variable), main-only manual
writes, staging-only label writes, the `needs-gemini` label being the only one that asks, no request on a push,
markers, unmarked requests, incomplete data, outages, a refused comment, a lost reply, dry runs, and the removed
automatic modes failing closed.
Not verified until the live manual trial: whether Gemini acts on the command when the marker line follows it,
whether GitHub accepts the comment with `issues: write` alone, whether Gemini answers `github-actions[bot]`, the
exact Gemini bot login, and that GitHub starts the label run with this token on a real PR.
