## 2026-12-30 — Agent tools that do not know the Dev branch yet

**Severity:** MED (items 1-4, 6-8, 11-12 and 14); LOW (items 5, 9-10 and 13). **Area:** agent tooling, Dev database job. **Status:** OPEN.
**Owner:** unassigned (items 3 and 4 are in `.github/`, so they need Max's approval; Serhii runs that job). **Tracked:** #4756 for the Sol proof tool, which is separate from this list.

Found by the three advisory Sol reviews of the change that made `Dev` the default for agent work. None of them touches the live app or staging.

1. **MED — The Claude review script has no whole-branch scope for Dev.** `scripts/run-claude-review.mjs` can compare a branch with staging or main only, so a pair review of a Dev branch gives Claude one commit at a time while Codex reads the whole branch. The two can then disagree about a change that a later commit undid. Fix: a `base-dev` scope.
2. **MED — The schema registry and types cannot be generated from the Dev database.** `scripts/regenerate-schema-registry.mjs` reads live or staging. A database function that is only in Dev is missing from both files until its work moves to staging. Fix: a `--dev` mode.
3. **MED — A migration that staging renumbered can be refused on its way back into Dev.** The restamp tool updates the link in the file's header comment, and the Dev stamp check compares the files byte for byte. The catch-up PR then goes red until someone settles it with Serhii.
4. **MED — An older staging migration can replace a newer Dev version of the same function.** The Dev job applies older files after newer ones, as staging's does. If both define the same database function, the older definition wins in Dev. This was there before this change.
5. **LOW — A branch cut from an old commit that Dev and staging share is compared with staging.** `scripts/lib/dev-base.mjs` reads the base from history. A branch cut from the latest `origin/Dev`, as the rules ask, is always recognised.
6. **MED — Codex can run out of review rounds on a Dev pull request.** Its push needs a Luna receipt on the pushed commit, and a change on the Sol list gets two Luna rounds. A third commit then has no way to earn one until the Sol proof tool works against Dev (#4756). Codex stops there and tells Mason.
7. **MED — Nothing enforces the wait after a Dev migration.** The rules say no second merge until the `Dev database` run is green, but GitHub still offers the merge button. The person merging has to check.
8. **MED — The known-issues queue reads one branch.** `scripts/known-issues-queue.mjs` reads Dev, so an entry added or closed on staging is seen only after the next catch-up. It also still skips every entry in Taha's areas with no end date, as it did before.
9. **LOW — The first push of a catch-up branch can skip some local checks.** The pre-push scope compares such a branch with staging, so the changes coming from staging are not counted. GitHub's checks still run on all of them, and it worked this way before.
10. **LOW — The refusal for a pull request from Dev itself into staging names the wrong next step.** It says a person can merge it; the rule is to close it. Reword it once #4757, which edits the lines beside it, has landed.
11. **MED — `ship.md` wording to settle in the commit that follows #4757.** That commit edits the same lines and gets its own review:
    - Step 8's merge command says squash, but a catch-up from staging into Dev needs "Create a merge commit".
    - The watcher's READY line still asks for a clean readiness report and a proof path, while › Dev accepts an advisory Sol read.
    - The `Dev database` command should also show that the apply step ran.
    - The Dev site check should ask for a successful Vercel status and the new bundle, as the staging check does, and for the Edge Function deploy step to have run.
    - The handover of a staging pull request to a person should list what they check first: the exact commit, the Sol proof, open reviews and the release freeze.
    - The Codex handoff skill should name the hotfix and release route.
12. **MED — Do Taha's areas still need his approval in Dev?** Max wrote on 2026-12-24 that nobody's approval is needed there. Mason said on 2026-12-27 that Taha's areas keep the same gates as staging. The rules follow Mason's answer until he changes it.
13. **LOW — Some tools name the Dev base by its short name.** The restamp, stamp and docs checks read `origin/Dev`, so a local branch with that same name could be read instead. A checkout that has never fetched Dev is compared with staging without a warning.
14. **MED — The workflow review accepts only staging or production.** `review-workflow` and the field plan's screen gate have no way to look at a function that is only in Dev.
