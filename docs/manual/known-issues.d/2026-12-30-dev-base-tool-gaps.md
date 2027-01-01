## 2026-12-30 — Agent tools that do not know the Dev branch yet

**Severity:** MED (items 1-4, 7, 8, 12 and 14); LOW (items 5, 9, 11 and 13). Items 6, 10 and 15 are fixed. **Area:** agent tooling, Dev database job. **Status:** OPEN.
**Owner:** unassigned (items 3 and 4 are in `.github/`, so they need Max's approval; Serhii runs that job). The Sol proof tool (#4756) was fixed on 2026-12-31.

Found by the four advisory Sol reviews of the change that made `Dev` the default for agent work. None of them touches the live app or staging.

1. **MED — The Claude review script has no whole-branch scope for Dev.** `scripts/run-claude-review.mjs` can compare a branch with staging or main only, so a pair review of a Dev branch gives Claude one commit at a time while Codex reads the whole branch. The two can then disagree about a change that a later commit undid. Fix: a `base-dev` scope.
2. **MED — The schema registry and types cannot be generated from the Dev database.** `scripts/regenerate-schema-registry.mjs` reads live or staging. A database function that is only in Dev is missing from both files until its work moves to staging. Fix: a `--dev` mode.
3. **MED — A migration that staging renumbered can be refused on its way back into Dev.** The restamp tool updates the link in the file's header comment, and the Dev stamp check compares the files byte for byte. The catch-up PR then goes red until someone settles it with Serhii.
4. **MED — An older staging migration can replace a newer Dev version of the same function.** The Dev job applies older files after newer ones, as staging's does. If both define the same database function, the older definition wins in Dev. This was there before this change.
5. **LOW — A branch cut from an old commit that Dev and staging share is compared with staging.** `scripts/lib/dev-base.mjs` reads the base from history. A branch cut from the latest `origin/Dev`, as the rules ask, is always recognised.
6. **MED — Codex can run out of review rounds on a Dev pull request.** Its push needs a Luna receipt on the pushed commit, and a change on the Sol list gets two Luna rounds. Fixed 2026-12-31: a clean Sol proof on the pushed commit now stands in, because the Sol tool reviews against Dev.
7. **MED — Nothing enforces the wait after a Dev migration.** The rules say no second merge until the `Dev database` run is green, but GitHub still offers the merge button. Whoever merges, a person or Claude, has to check: the merge check does not (since 2026-12-31 Claude may merge a migration PR there). The same is true of the 4-hour hold in `ship.md` Step 8 item 4a.
8. **MED — The known-issues queue reads one branch.** `scripts/known-issues-queue.mjs` reads Dev, so an entry added or closed on staging is seen only after the next catch-up. It also still skips every entry in Taha's areas with no end date, as it did before.
9. **LOW — The first push of a catch-up branch can skip some local checks.** The pre-push scope compares such a branch with staging, so the changes coming from staging are not counted. GitHub's checks still run on all of them, and it worked this way before.
10. **FIXED 2026-12-30 — The refusal for a pull request from Dev itself into staging named the wrong next step.** It now says to close it.
11. **LOW — The Codex handoff skill does not name the hotfix and release route.** The other `ship.md` wording listed here was settled on 2026-12-30, after #4757 landed.
12. **MED — Do Taha's areas still need his approval in Dev?** Max wrote on 2026-12-24 that nobody's approval is needed there. Mason said on 2026-12-27 that Taha's areas keep the same gates as staging. The rules follow Mason's answer until he changes it.
13. **LOW — Some tools name the Dev base by its short name.** The restamp, stamp and docs checks read `origin/Dev`, so a local branch with that same name could be read instead. A checkout that has never fetched Dev is compared with staging without a warning.
14. **MED — The workflow review accepts only staging or production.** `review-workflow` and the field plan's screen gate have no way to look at a function that is only in Dev.
15. **FIXED 2026-12-31 — Nothing stopped an agent squashing a catch-up from staging into Dev.** Claude's merge check now refuses a PR into Dev that carries staging's own commits; a person merges it with a merge commit.
