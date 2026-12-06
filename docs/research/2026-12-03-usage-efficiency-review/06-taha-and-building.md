# Section 6 - Working with Taha, and the building flow (2026-12-03)

Window: 2026-11-19 to 2026-12-03. Evidence: `gh` (read-only), Claude transcripts (assistant text only, streamed), memory notes, repo files. All hour/percentage figures are my estimates from that data.

## 1. Summary

- **Taha is not the main friction; the machinery around him is.** Agents add very little noise to his PRs (16 agent comments across his last 60 PRs; the rest is Vercel, CodeRabbit and his own "Staging proof" lines). But 19% of our PRs are gated on him, and those wait about 5x longer than the rest (median 12h vs 2.4h; p90 63h vs 10h).
- **Mason is a relay and an approval click, not a decision-maker, in most of his prompts.** I found about 560 distinct "NEEDS MASON" asks in 15 days (about 37/day, 181 sessions). By keyword sort, roughly 55% are process asks (Sol review-round approvals, skip replies, merge overrides, tool outages) and under 10% are clearly business-only. Slack sends to Taha also need his click each time (192 send attempts in 31 sessions).
- **Lane rules are encoded in three places that disagree over time** (AGENTS.md, ship.md, 12+ memory notes) and one 818-line guard that is already on the books to expire. Several rules were corrected by Mason within a day (blanket migration wait, 4h hold for supplier work), and two merges on the override annoyed Taha enough to ask twice for them to stop.
- **Time to staging is dominated by waiting, not building.** Median open-to-merge 4.0h across 351 staging merges, but lane/hold areas take 35-47h median (billing 35h, customers 44h, field-app 46h, quotes 47h). Freezes (12-02 22:00 to about 12-03 10:00) and Sol's 24h proof expiry add dead time.
- **Biggest single saving:** replace the per-PR "wait for Taha" mechanics with one shared lane board plus a once-or-twice-daily batch review window for Taha, and stop agents relaying through Mason on Slack.

## 2. Findings

**F6.1 - Taha's lane/approval gate is the longest wait in the pipeline.**
- 358 PRs merged in 14 days from Mason's account (about 26/day at peak); 51 carry `ready-for-taha`, 31 `taha-approved` (labels, `gh pr list --author masonwells1`).
- Open-to-merge into staging: no Taha label median 2.4h (n=290); `ready-for-taha` median 12.1h, p75 25h, p90 63h (n=40); `taha-approved` median 12.4h, p75 62h (n=27).
- Still open and waiting on him as of today: #2650 (release-notes tooling, since 11-26), #2620, #2706, #2769, #2804, #2830, #2835. #2650 is a docs/tooling PR sitting a week.
- Impact (estimate): the gated 19% of PRs hold most of the long-tail wait; this is mostly wall-clock, not tokens, but it keeps worktrees/sessions parked and drives restamp/catch-up work.

**F6.2 - Approvals arrive in batches, and each lost approval costs a round trip.**
- Memory `project_staging-freeze-v022...`: Taha "is holding all Approves until v0.2.2 is live", with #2769/#2835/#2842/#2706 "first in line after".
- Memory `feedback_lost-taha-approval-slack-reconfirm-2026-12-02`: a push dismisses his approval; the rule is to Slack him to re-approve. #2706 shows a `DISMISSED` Taha review. `feedback_finish-all-pushes-before-taha-approve` exists for the same reason.
- Impact: each dismissed approval is at least one Slack round trip plus a Mason click on the Slack send.

**F6.3 - Agent-to-Taha comment volume is low and mostly useful; the noise is bots.**
- Across Taha's last 60 PRs: Taha 66, CodeRabbit 62, Vercel 61, github-actions 10, Mason's account (agents) 16, Codex app 1.
- Agent comments I sampled (#2556, #2858, #2839) are substantial audits or Sol wording, not chatter. CodeRabbit is the big noise source (a 28k-character summary comment on #2556) and is meant to be optional (AGENTS.md); the Vercel bot posts one comment per deploy.
- Impact: low. Not a place to save much; the fix is making CodeRabbit truly off by default and hiding bot comments, not limiting agent comments.

**F6.4 - Lane and hold rules are scattered, repeatedly corrected, and policed by an 818-line guard.**
- Written in: AGENTS.md lines 64-67; `ship.md` "Taha's PRs" and "Staging" (about 40 lines); at least 12 memory notes (4h hold, hold list, supplier exception, lane migrations, lost approval, hands-off, quote UI, freeze, billing lanes). Memory index alone has 9 Taha lines in "Live traps".
- Rule churn (from memory): 4h blanket hold (11-08) -> hold list (11-09) -> "or Taha commented" (11-09) -> supplier exception (11-25); "every migration waits" (11-23 3:59pm) corrected the same night as too slow ("blanket rule slowed work too much", audit found "one MED" in 100 PRs).
- Guard cost: `taha-lane-lib.mjs` 818 lines + 715 lines of tests, `taha-ready-after-sol.mjs` 235, prompt hook 45, push guard 52, plus `taha-ready.yml` bot. Hang-ups report: 41 "TAHA LANE BLOCK" blocks in 12 sessions, plus 52 "teammate comments" merge-gate blocks in 14 sessions. A false positive on supplier quotes needed its own fix PR (#2548).
- The lane itself ends 2026-12-15, so most of this machinery has about 12 days left to earn its keep.

**F6.5 - The "wait for Taha" rules have been broken under pressure, which cost trust.**
- Memory `feedback_taha-lane-no-override-share-sol-wording-2026-12-01`: #2786 and #2761 merged on the override before his Approve, 30 Nov and 1 Dec; "Taha asked twice for us to stop"; Mason apologised in Slack. Earlier: #2438 merged without his new Approve (a "NEEDS MASON" prompt on 11-26 confirms it).
- Cause: an override code existed, and the captain session had a queue to drain. Fix already adopted (no override); the point is the guard allowed it.

**F6.6 - Slack is the real channel to Taha, and Mason's click gates every send.**
- Transcript counts since 11-19: 192 `slack_send_message` and 11 drafts across 31 sessions; 264 searches, 121 thread reads, 83 channel reads across about 30 sessions.
- `.claude/settings.json` puts Slack send on the ask list; memory `slack-sends-wait-at-prompt-when-mason-away` records sends waiting 186, 61, 13, 10 min while Mason was away even after he said "auto send".
- GitHub side: `taha-ready.yml` pings #crx-reviews once per head with one reminder after 24h; `daily-landing-summary.yml` and `release-flow.yml` also post to Slack. So there are three Slack paths (Mason relay, bot ping, daily summary) with no shared board.
- Memory `release-freeze-expires-sol-and-overwatches`: a Haiku Slack watch ran 5x/hour overnight at about 80k tokens each (about 40 runs) and found nothing new. Estimate: 3M+ tokens for one night of "is Taha done yet".

**F6.7 - Mason's "NEEDS MASON" prompts are mostly process, not business.**
- Method: streamed assistant text blocks since 2026-11-19, regex `NEEDS MASON - (ACTION|DECISION) REQUIRED`, de-duplicated by session and opening text: 562 asks (431 DECISION, 131 ACTION), 181 sessions, peak 85 on 11-22, 79 on 11-23.
- Keyword sort (rough): about 311 process-only (Sol round or skip approvals, decision-log entries to allow a 5th Sol round, merge override, Codex credits out, stuck migration preflight), 46 business-only, 68 mixed, 137 other. 172 mention Sol rounds/skips/decision-log directly.
- Examples that agents should have settled: "Sol refuses a 5th review round unless the decision log has a dated entry" (11-25); "Your OK was recorded as 'Yes, allow 5-10'... Sol read that as..." (11-21, a wording error by the agent); "Codex has used up its credits" (11-26, informational); "click Ready for review on PR #2854. Agents aren't permitted" (12-01).
- Genuine business asks do exist: below-cost billing, early-pay discount, supplier price-jump warning threshold (3x), rebate rule, "undo a mistaken Job done". They usually already came with a recommended answer.
- Also two conflicting answers from Mason to two sessions on #2614 (11-26), a symptom of many parallel sessions each asking.

**F6.8 - Time from idea to staging: planning is front-loaded, review rounds and holds do the damage.**
- Pre-code pilot (`docs/research/2026-11-09-pre-code-planning/README.md`): money/database PRs median about 5 fix rounds (range 3-8), other feature PRs about 2.5; build sheets themselves took about 6 review rounds (#1681: about 26 Luna rounds over 44 commits).
- The contract's cold challenge (Astra) found 25-44 items per contract in the pilot-log rows I read, all "settled", with Mason questions per change 0-5. That is a real up-front cost on every money/stock/permission change.
- Open-to-merge by topic (hours, median / p90): products 8.9/17; docs 7.9/62; database 11.5/66; deliveries 18.5/62; billing 35.5/66; customers 43.7/76; field-app 45.9/65; quotes 46.6/62; inventory 46.6/111.
- Stalls, in order of what I saw: (1) Taha approval or 4h hold, (2) Sol 24h proof expiry during freezes, (3) Mason's yes on round caps, (4) migration restamping when parallel PRs land (`project_parallel-staging-prs-restamp-and-docker-queue`), (5) Docker.

**F6.9 - Local proof depends on Docker, which has crashed repeatedly.**
- Memory: 12-02 every plain Docker Desktop restart crashes on stale socket files; fix is `C:\Claude\docker-safe-start\Start-DockerSafe.ps1`; one prompt on 12-02 22:40 escalated to Mason ("every request fails with HTTP 500"). Earlier: address-pool widening (11-26), a no-container-prune rule, and provers must run one at a time across sessions or the PC overloads.
- `scripts/local-app/` holds about 25 files (walkthrough, seeds, lane-lock, proofs). `lane-lock.mjs` serialises sessions on the local app. This is working infrastructure, but a single laptop is the bottleneck for every session's proof.

**F6.10 - Freezes and release timing are a recurring dead zone.**
- 12-02 22:00 freeze for v0.2.2 expected to lift about 05:00, actually about 10:00 (Taha's release automation hit a GitHub rate limit). Two PRs' Sol proofs expired; a stale doc-stamp blocked Sol runs until #3007 landed.
- 14 of 25 open PRs today were created 12-03 (queued behind the freeze), so the freeze creates a burst of waiting PRs that then all need catch-up.

## 3. Suggestions

**S6.1 - ADD a single shared "lane board" (one page, in the repo or a Slack canvas) listing each live lane, its owner, dates, and the 3-5 rules; make AGENTS.md point at it. (Fixes F6.4, F6.5)**
- What it saves: one place to read instead of 12 memory notes plus ship.md plus AGENTS.md; agents stop re-deriving the rules; fewer false-positive blocks.
- Content: Taha lanes to 12-15 (quotes, bookings, purchasing holds, chem billing), field billing = Mason, hold-list files, "Approve on current head, no override", freeze rule.
- Risk: low (docs only). Needs one owner to keep current. Safety still enforced by: merge guard, `Sol` list, GitHub Approve requirement.
- Effort: S.

**S6.2 - CHANGE Taha review to a fixed batch window (for example 2 slots/day, announced once) instead of per-PR pings and "or 4h" holds on gated PRs. (Fixes F6.1, F6.2, F6.6)**
- Agents batch all `ready-for-taha` PRs into one list (the existing bot can build it), finish all pushes first (existing rule), then Taha clears the list in one sitting. Pushes after Approve are the only thing that dismisses approvals, so the batch cuts re-approvals.
- Saves: the long tail (p75 25-62h) shrinks toward the next window; fewer Slack pings and reminders; fewer dismissed approvals.
- Risk: Taha has to agree and keep to it. It also increases dwell for urgent fixes: add a "needs Taha now" label for those.
- Safety still enforced by: Taha's GitHub Approve on the head, Sol on the Sol list, CI.
- Effort: S (agreement) plus M (bot tweak).

**S6.3 - CHANGE the 4h hold to apply only where Taha is the actual reviewer of record (his lane files), and drop it everywhere else. (Fixes F6.1, F6.4)**
- Evidence it is already unevenly applied: supplier exception (11-25), lane-migration correction (11-23), Mason's "quality is holding" (audit: one MED in 100 PRs). `topic:customers` has a median 44h open-to-merge; products 9h.
- Saves: hours of wall-clock on customer/product/shared-plumbing PRs. Risk: a real conflict with a Taha open PR goes unseen; mitigate by keeping the file-overlap check (already in the merge gate) as the only hold.
- Safety still enforced by: Sol list, CI, file-overlap check, owner-hold-lib.
- Effort: S. Needs Mason + Taha yes since both agreed the hold list.

**S6.4 - CUT, at 12-15 (or before), the Taha lane guard stack as a package: `taha-lane-lib.mjs` (818 lines + 715 test), `taha-lane-prompt.mjs`, `taha-ready-after-sol.mjs`, the `ready-for-taha` bot. Keep only the branch-push guard (52 lines) and the GitHub Approve requirement. (Fixes F6.4)**
- Saves: about 1,800 lines to maintain; the 41 "TAHA LANE BLOCK" stops and their false positives; per-PR prompt text. Plan the removal as a reviewed guard-cleanup PR (AGENTS.md allows it) naming what still enforces it: Taha's Approve, hands-off rule on his branches, merge gate.
- Risk: after 12-15 lanes are Mason's again in any case, so risk is low then; before 12-15 not recommended.
- Effort: M.

**S6.5 - ADD one short weekly sync doc with Taha (a repo file or Slack canvas, 10 lines) holding: this week's lanes, what he is building, what is waiting on him, decisions needed from Mason, freeze dates. Agents append, Taha and Mason read. (Fixes F6.6, F6.7, F6.10)**
- Saves: replaces ad hoc Slack searches (264 in two weeks) and overnight "is he done yet" watches; Mason stops relaying.
- Include the release schedule: Thursday release bot, freeze start/end, expected lift ETA, and the PRs whose Sol proofs will expire in the freeze.
- Risk: stale doc; keep it generated by the existing daily-landing-summary where possible. Effort: S.

**S6.6 - CHANGE Slack so agents can post in one fixed channel (#crx-work) and thread without a click each time, scoped to a small set of message types (re-approve request, status for the release thread, answered question). (Fixes F6.6)**
- Mason already pre-approved the re-approve message type (12-02). Extend it to a reviewed template list and leave anything else on the ask list.
- Saves: Mason's clicks (192 send attempts) and overnight stalls (sends waited up to 186 min). Risk: a wrong message to a partner; mitigate with templates, read-only business-fact content, no money amounts.
- Effort: S (settings plus a short note). The permission change is Mason's call.

**S6.7 - CHANGE "NEEDS MASON" so only genuine business choices use it; ask technical/process things in a separate "FYI, doing X" line. (Fixes F6.7)**
- Specifically stop asking Mason to approve Sol round counts, decision-log wording and skip replies when no business rule is in play: set the standing rule (already M6: "Sol capped at 2 rounds per plan; leftovers to Mason") and let the captain apply it. Agents re-word any "decision log wording" error themselves instead of escalating.
- Expected effect (estimate): remove roughly half of the about 37 daily prompts.
- Risk: a real risk trade-off gets buried; keep the AGENTS.md list (deletions, unrequested money/stock/customer change, failed live apply).
- Safety still enforced by: the same list in AGENTS.md. Effort: S.

**S6.8 - CHANGE the freeze handling: announce the freeze one message earlier, queue the post-lift checklist (doc stamp PR first, Sol re-runs for proofs that expire), and watch Slack at 30 min until Taha posts an ETA, then only near the ETA. (Fixes F6.10)**
- Already in memory (`release-freeze-expires-sol-and-overwatches`). It should be a standing step in the release runbook, not a lesson. Saves a night of about 40 Haiku runs and morning restarts.
- Effort: S.

**S6.9 - KEEP plan-contract but cap its cold challenge to one pass with a short list of must-answer items, and run it only when the change touches a Sol-list path; skip for UI-only or docs. (Fixes F6.8)**
- Evidence: 25-44 challenge items per contract, all "settled", and plan docs themselves took about 6 rounds before the pilot. The pilot benefit (plan mistakes caused Sol rounds 4-8) is real; the cost is the unbounded rounds.
- Effort: S.

**S6.10 - ADD a Docker health check and one-command recovery in the first line of the walkthrough skill, and a local queue so only one prover runs at a time. (Fixes F6.9)**
- The `lane-lock.mjs` already exists; make it default for provers. Saves the repeated Docker-down escalations to Mason. Effort: S-M.

## 4. Things that are working well - keep

- **Taha's own throughput and quality:** 68 PRs in two weeks, most merged within hours (#2865-era M-series). His audit found one MED in 100 merged PRs (memory), which is the evidence that quality is holding without heavy gates.
- **Low agent noise on his PRs:** 16 agent comments in 60 PRs; substantive audits with Sol wording are the right kind to post.
- **Hands-off-his-branch rule and push guard** (`check-taha-branch-push.mjs`, 52 lines): small, clear, keeps agents from rewriting his work.
- **`taha-approved` and "Approve on the current head, no override"** (post 12-01): costs a wait but is the rule that restored trust.
- **Clear exception for field billing = Mason's** (11-21) so agents know where they can build.
- **Mason's decision answers tracked in memory** (field build kit M1-M9, 12-02 decisions) are concrete one-line business answers; the kit's park-and-stack method lets slices 0-1 move without waiting.
- **Staging-first flow:** 351 PRs merged in 14 days with a 2.4h median for ungated work; the `on-staging`/`verified-on-staging` labels cover almost every merge (349/351).
- **plan-contract pilot design**: measured, with a log. The idea (settle behavior before code) targets exactly the late-round problem.

## 5. What I could not check

- Slack contents themselves (private or auth-gated; I counted tool calls, not message text), so I cannot say how much of Taha's feedback arrives only on Slack versus PR comments.
- Exact per-PR time waiting on Taha versus on CI, Sol or Mason. I used PR open-to-merge by label as a proxy; label timing was not pulled from the issue timeline.
- Whether the prompts I classified as "process" were forced by AGENTS.md rules or chosen by the agent; classification was keyword-based and rough.
- The Codex side of Taha/Mason asks (Codex session logs not mined in this section).
- Real number of review rounds for a typical feature this fortnight; I used the 11-09 pilot baseline (5 rounds money/DB, 2.5 other) rather than recounting.
- Time-to-first-Taha-review for PRs from Taha's perspective (what he sees in his notifications).
