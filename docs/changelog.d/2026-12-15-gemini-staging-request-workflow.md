## 2026-12-15 - Gemini staging review request workflow (off by default)

New `.github/workflows/gemini-staging.yml` and `.github/scripts/gemini-staging.mjs` post the fixed comment
`/gemini review`, followed on a second line by an HTML marker naming the pull request and its head commit,
at most once per head on open, ready pull requests into `staging` in this repository. Drafts, other bases,
fork heads, release back-merges (head `main`) and `[HOLD FOR MASON]` titles are skipped.

Token: `issues: write` for the one REST comment; `contents` and `pull-requests` are read only, and there is
no other write permission (Mason, 2026-12-15). If GitHub refuses the comment with these permissions (as it did
for taha-ready on 2026-11-24), the run fails red, posts nothing and does not widen anything.

It runs only from `main`, never checks out pull request code and uses no secrets. The script refuses any real
(non-dry) run unless it is inside this repository's workflow on `main` (`GITHUB_WORKFLOW_REF`); offline tests
and a local `--dry-run` still work, and a dry run against another repository is refused.

Deduping: a comment with the marker for this exact pull request and head means already asked. A Gemini review
of that exact head means already reviewed; a late review of an older head does not count. An unmarked
`/gemini review` (typed by a person) counts as asked unless it is older than the head commit's committer date.
Incomplete data (an unreadable comment, review author or date) means that pull request is skipped.

Before posting it re-reads the pull request; a push, draft flip, retarget or hold in between means no comment.
Reads retry at most three times with a 60-second limit per call; the comment is tried once per run, so a late or
lost reply is never re-posted (the next run sees the marker). The first failure ends the run, bounding traffic
during an outage. It never waits for or assumes Gemini's answer.

Only the manual one-PR run works until a person sets the repository variable `GEMINI_STAGING_AUTO` to `on`
after an approved trial; that enables the CI runs and a catch-up every 15 minutes that lists open staging
pull requests through the paginated REST API (at most five requests a run).

Early requests (Mason, Option A, 2026-12-16): a pull request's CI run triggers a request when it starts
(`workflow_run` `requested`), and again when it completes as a fallback; the marker means the same head is
asked only once. If GitHub's event names no pull request, the script makes one bounded lookup of open staging
pull requests on that branch in this repository and keeps only those whose head is exactly the CI commit;
with no same-repository branch, or no exact match, nothing is posted and the catch-up covers it later.

Proof: `node --test .github/scripts/gemini-staging.test.mjs` passed 21 tests with a fake GitHub, including the
exact token permissions, main-only writes, markers, unmarked requests, incomplete data, outages, a refused
comment, a lost reply, pagination, the per-run cap, dry runs, early-then-fallback requests and missing event
links. A local read-only dry catch-up listed the live open staging pull requests and posted nothing; a local
read-only dry event run with no event link found #4051 by its exact head and nothing for a wrong head.
Not verified until the live manual trial: whether Gemini acts on
the command when the marker line follows it, whether GitHub accepts the comment with `issues: write` alone,
whether Gemini answers `github-actions[bot]`, the exact Gemini bot login, and how often GitHub's CI-start
event arrives without a pull request link.
