# Final report — usage, cost and friction review (2026-12-03)

**Status: READ-ONLY REVIEW COMPLETE. Nothing has been changed.** Evidence: section files 01–06; first-draft suggestions 10; Codex Astra's full challenge `11-codex-astra-challenge.md`. All cost numbers are **estimates** from the usage script (relative units, not dollars). Window: 11/19–12/3.

## 1. What we found (plain English)

- **Work is getting done fast.** About 27 changes land on staging a day; a typical one takes 4 hours from opening to landing. Guard refusals have already halved since 11-19. This is a tune-up, not a rescue.
- **Claude's biggest cost is "carry-on luggage".** Every single step Claude takes re-reads a ~90K-token startup bundle: a list of ~130 skills, 566 tool names (229 belong to a reverse-engineering tool CRX never uses), plus Gmail/Drive/PDF/desktop-control tools. Roughly a third of Claude cost is re-reading that bundle (an estimate; Codex rightly says it must be measured before we promise savings).
- **Claude's second cost is watchers waking up for nothing.** "Captain" sessions get woken every 3–8 minutes by GitHub-watcher scripts and helper messages; a third of those wake-ups do nothing. Sessions with 50+ wake-ups hold ~28% of cost.
- **Codex's biggest cost is two of your Codex app threads.** They used ~48% of all logged Codex tokens: one ran 9 days on Sol at "medium" with goal mode looping by itself (~1 billion tokens on 11/26 alone). About half of what you typed into Codex was "has Taha approved / is it merged / check CI" — the merge captain's job, which re-reads a huge thread each time (~16–24M tokens per question).
- **Review loops.** Luna reviews average 2.6 rounds per branch; a quarter of branches go 4+ rounds. A Luna "clean" didn't make Sol any more likely to pass (rough data). Script-run reviews aren't logged at all, so true Codex spend is higher than we can see.
- **You are a click-and-relay bottleneck.** ~37 "NEEDS MASON" asks a day, and a rough sort says over half are process questions (review rounds, wording, overrides), not business decisions. Plus ~190 Slack sends each needing your click.
- **Taha's lane slows PRs ~5×** (median 12h vs 2.4h), and lane rules are scattered across 12+ notes and an 800-line guard that has refused 41 times. Agent comments on his PRs are low; the bots are the noise.
- **Over-built bits:** ~19 of 25 repo commands unused in two weeks (each kept in 3 copies); `ship.md` is 42 KB and the guardrails doc 233 KB; 1,937 changelog fragment files; 16 of 18 recent version tags were hotfixes (~5 only to stamp docs); two GitHub checks that have **never started** (20/20 startup failures) leave a permanent red mark on every PR.
- **One real safety gap found:** Under heavy machine load some guards may not block as intended (details kept out of this public repo until fixed; see the held item B10).

## 2. What Codex (Astra) pushed back on — and what I accepted

Astra found 57 problems with the first draft (verdict NEEDS-WORK). It did see the full packet. The ones that changed the plan:

| Astra's point | My call |
|---|---|
| Don't let a dated memory line auto-lift the staging freeze — only Taha's "v0.2.2 is live" lifts it. | **Accepted.** Dates become reminders to check, never auto-unlocks. |
| One of the "always failing" checks (private-artifact containment) is a security check; the copy in CI isn't the same guarantee. Fix it, don't delete it. | **Accepted.** Repair that one; only the CodeRabbit wrapper is a candidate to delete. |
| Lighter CI on staging pushes could miss two changes that each pass alone but break together. | **Accepted.** Dropped. |
| Retiring the Taha-lane guard may remove the only thing enforcing his Approve on our PRs. | **Accepted.** Held until we prove GitHub itself enforces it. |
| "Agents decide round caps" must never turn an unfixed finding green. At the cap the PR stays blocked. | **Accepted.** Only wording/duplicate asks stop going to you; real blocks still stop. |
| Several "harmless" guard loosenings (hard reset on a clean folder, `rm -rf` on temp, git checkout/stash on hooks) can destroy work or swap a guard. | **Accepted.** Replace with clearer refusal messages + new worktrees in `C:\CRX_wt`, not loosened rules. |
| Savings numbers are overstated (Codex 41–62%, not 55–70%; watcher savings partly double-counted). | **Accepted.** Measure first, promise later. |
| Change one safety boundary at a time, with a test that it still refuses a bad action. | **Accepted.** Built into the rollout. |
| Disable only Impeccable's failing CRX start-up step, not the whole plugin. | **Accepted.** |

Where I disagree slightly: Astra wants a full baseline before *anything*. Your own Codex habits and the startup-bundle trim are reversible in minutes, so I'd start those now and measure as we go.

## 3. Final recommended plan (in order)

**Phase 1 — habits, no code (start now, biggest savings)**
1. **Codex app:** one short thread per task; turn off goal mode when waiting on people; don't ask Codex "is X merged / did Taha approve" — ask the Claude captain. Default picker to Terra or Luna medium for everyday questions; Sol only when building risky work.
2. **One owner per PR** with a short handoff (head commit, holds, proof, next event); stop duplicate helpers polling the same PR.
3. **Agents stop asking you process questions** (wording, duplicate asks, routine outages reported once). Real business decisions and blocked gates still come to you.

**Phase 2 — small, reversible fixes (one at a time, each proven)**
4. **Lean CRX startup bundle:** turn off unused tool servers for CRX (reverse-engineering, PDF tools, Gmail, Drive, desktop control) and unused design/marketing skills — keep browser and the local database route so local proof still works. Measure with `/context` before and after.
5. **Repair** the private-artifact containment check; remove the broken CodeRabbit wrapper only after confirming no required check depends on it.
6. **Guard messages, not guard holes:** the proof guard says "missing / wrong commit / expired / review failed" in plain words; new worktrees go in `C:\CRX_wt` (removes the biggest false-refusal cause); fix the merge-gate text-matching bug.
7. **Disable Impeccable's start-up step for CRX only** (it times out every time, 5+ seconds per session). *Your OK needed — it's your install.*
8. **Log review token use** (a small summary per review, no review text) so Luna/Sol cost becomes visible.

**Phase 3 — trials, measured against the Phase 1–2 baseline**
9. Replace one GitHub-watcher helper with a plain script that only wakes Claude on real events; compare missed events and cost.
10. Trial "straight to one Sol + one batched fix round" on a few risky PRs (Sol gate unchanged; at the cap the PR stays blocked).
11. Fresh, bounded builder runs instead of 15-round Luna builder marathons.

**Phase 4 — cleanup and coordination**
12. Delete truly-unused commands after checking Codex and scheduled callers (keep rollback findable); merge the review-command family; one copy of each rule where it belongs.
13. Trim MEMORY.md (archive stale notes after a reference check; dates become reminders).
14. Release docs: stop doing separate "doc stamp" hotfixes — only after proving live-migration records stay immediate.
15. **With Taha:** one private lane record you both agree on, review slots arranged with him (pushes finished first so approvals aren't dismissed), and a 12-15 conversation about what ends and what continues.

**Held (not doing unless you decide later):** removing the extra Luna + Opus review on Codex pushes; Slack posts without a click; retiring the Taha-lane guard; one big "hook router"; lighter staging CI; merge queue.

## 4. Things that work — keep
Sol exact-commit review on money/stock/database/login work; Taha's Approve on his lane; teammate-comment and green-check merge gates; GitHub branch protection; plan-contract (one challenge, reopen only if the design changes); wrap-session/retro/handoff/compact (cheap, ~1% of cost); security-review; the irreversible-action skills.

## 5. Decisions only you can make
1. **Change your Codex app habits** (Phase 1 item 1) — it's your own tool use.
2. **OK to disable Impeccable's failing start-up step for CRX** (item 7).
3. Later, with Taha: the lane record and review slots (item 15).

## 6. What was not checked
Real dollar cost; exact token split of the startup bundle; why the two workflows fail to start; whether GitHub itself enforces Taha's Approve; script-run Codex review cost (not logged); per-PR rework of Codex-built work; Slack message contents. Counts come from capped samples and a holiday-affected window.
