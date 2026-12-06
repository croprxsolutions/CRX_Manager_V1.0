# Section 4 - Working with Codex more efficiently (2026-12-03)

Window 11/19 - 12/3. All numbers are measured from Codex session logs (`C:\Users\mason\.codex\sessions`), Claude transcripts (de-duplicated by tool-call id), `git` round counters and `gh`, unless marked "estimate". Script reviews (`luna-review.mjs`, `write-codex-push-proof.mjs`, `codex-hunt.mjs`) run `codex exec --ephemeral`, so they leave NO session log: the 4829M tokens in the usage script do not include a single script review. The real Codex bill is larger than reported.

## 1. Summary

- Half of all Codex tokens (2317M of 4829M) are two long-lived interactive threads Mason typed into in the Codex desktop app, both `gpt-6.2-sol` at `medium`. No script, doc or config pins that: the app's per-thread model picker sets it (`thread_settings_applied` in the logs; `~/.codex/config.toml` default is `gpt-6.1-terra`/`medium`). One thread ran 9 days, 60 turns, 5,879 model calls, about 248K tokens of context re-read on every call.
- Those threads are used as a second Claude: building PRs, polling "did Taha approve yet", merge/gate chasing. 88 of 167 of Mason's typed messages there are merge/gate/Taha/staging chasing. Each message cost an average 16-24M tokens, about the price of two complete fresh Sol/high bug-fix runs (5-10M each).
- Luna-until-clean does not predict Sol. After a Luna CLEAN, the next Sol blocked 21 of 37 times (57%); with no Luna first, Sol blocked 88 of 147 (60%). Luna ran about 1,900 completed rounds in the window against about 500 completed Sol runs. Sol-list work should go to Sol once, not through a Luna loop.
- The biggest single Luna spend is long builder sessions for one slice (field-db item 2.1: 20 sessions, 838M, 15+ fix rounds; item 2.2: 451M). Fresh single-purpose Sol/high builder runs cost 5-10M each by comparison (not the same size of task; see F4.4).
- A simpler model: one writer per task in a short, fresh thread; Claude owns merge-chasing; one Terra pass for ordinary code, one Sol pass (no Luna loop) for Sol-list code, one batched fix round. Estimated cut in Codex tokens: 55-70%.

## 2. Findings

**F4.1 Where the 4829M tokens go (measured, by session class).**
- Interactive threads in `C:\CRX_Manager`: 48 sessions, 2437M (50%). Two of them are 2317M (48%): thread A (started 11/25) 1459M, 5,879 calls, 60 turns, 10 compactions; thread B (11/27) 858M, 3,387 calls, 52 turns.
- Luna/xhigh builders in `C:\CRX_wt\*`: about 1,500M (31%): field-db 838M (20 sessions), field-db-2.2 451M (4), map-swap 212M (3), field-office lanes about 270M.
- Sol/high short builder or reviewer sessions: about 100 sessions, about 480M (10%), usually 8-14M each, 1 turn.
- Astra 11M, Terra 2M. Not in the number at all: every `luna-review`/Sol-gate/hunt call (ephemeral).
- Cached input is 98% of tokens (4741M of 4829M) because each call re-sends the whole conversation. Raw tokens overstate dollar cost (cached input is cheaper), but call count times context size is the driver, and both are huge in these threads.

**F4.2 The "sol/medium" mystery is two app threads, not a pin.** Thread A's first prompt is a read-only role-access audit; Mason then says "set a goal and finish it". Codex's goal mode then injected 31 "Continue working toward the active thread goal" prompts and the thread burned 1,007M tokens on 11/26 alone (about 32 hours of unattended looping, 130 `luna-review` and 42 Sol-proof invocations from inside it). From 11/28 on it still burned 15-24M/day while idle-looking (day rollovers, "keep an eye on #2706"). Thread B began "Create and activate a persistent Codex goal". Nothing in `docs/reference/codex-model-tuning.md` covers interactive app use, so the doc's pinned table (Luna xhigh / Sol high) says nothing about where half the spend happens.

**F4.3 Mason's 275 typed messages (167 are in the CRX_Manager threads that I could classify).** Keyword split: merge/gate/Taha/staging/proof 88; audit or question 24; build/fix/PR 24; handoff/archive/session management 13; short replies 18. Typical text: "check if Taha approved #2725 yet. if he has, recheck CI and Sol and have Claude merge it". The first message of thread B alone has 46 turns. This is Codex doing the merge-captain/status job that AGENTS.md assigns to Claude ("Codex never merges"), by polling inside a 250K-context thread. There is no written who-does-what split for Mason's own Codex use: AGENT_COLLABORATION.md covers coordinator/worker delegation, not "Mason opens Codex directly".

**F4.4 Builder comparison (Codex-built work).**
- Luna/xhigh builder, orchestrated by Claude (briefs open "from the orchestrating Claude session"): field-db 2.1 ran rounds 1 to 15b as separate `codex exec` sessions (round 5, 6, 7, 8 ... 14, 15b), 838M; map-swap rounds 1-3 212M; field-office lanes rounds 6-9 many sessions. Per-call input context is about 147K (field-db-2.2: 423M over 2,874 calls in one 18-turn session).
- Sol/high builder, one prompt per bug batch (bh2-stock, bh2-products, bh2-logins, delivery-edit-fixes, ...): 8-14M each, 1 turn, 60-120 calls, many then one "Fix round 1" at about 10M.
- Caveat: task sizes differ (a 15-round DB slice is bigger than a 4-issue fix batch), so I do not claim Sol/high is 40x cheaper; I claim the long-round Luna pattern is where the money goes, and the short fresh-session pattern is where it is cheapest.
- Rework signal: the 15 numbered rounds on 2.1 each came from review findings (Sol round 1 fixes, Luna r5 MEDs, "Mason's rule Normal CRX sale" #2738, DB-lane answers), i.e. builder runs restarted per finding batch, each re-reading the repo.
- Self-review: the tuning doc admits "Luna builds and reviews, so a Luna round on Codex-built code is self-review" (line near the pin table). That is where Luna-until-clean adds least.

**F4.5 Reviews: how many rounds, and does Luna predict Sol.**
- Luna rounds per branch (`C:\CRX_Manager\.git\crx-luna-guard-rounds.json`, lifetime counter, 495 branches): average 2.6; 1 round 42%, 2 rounds 24%, 3 rounds 10%, 4+ 24%; max 16.
- Luna runs in the window (unique tool results in Claude transcripts): FINDINGS 1,547, CLEAN 337, DID NOT RUN 216, STOPPED (cap) 55. So 82% of completed Luna rounds find something; about 10% of attempts do not run at all (no review, no clean). Terra: CLEAN 37, FINDINGS 78, DID NOT RUN 15.
- Sol attempts (same method): 501 completed runs across 182 PRs: 160 CLEAN, 312 BLOCKERS/HIGH (62% block; the Nov-24 note in `write-codex-push-proof.mjs` said about 88% and that Mason skipped 250+ HIGHs), 29 unparseable/not clean, 28 refused before running, 6 discarded because a newer run started. PRs that reached a clean proof needed on average 1.57 runs (78 first try, 21 second, 7 third, 7 four to seven). The Sol per-PR round counter printed in the output averages about 6 (it counts earlier rounds, stacked parents and non-completions), so Mason sees "round 6" on a typical PR.
- Luna vs Sol: Luna CLEAN then next Sol: 21 BLOCK / 16 CLEAN (57% block). Luna FINDINGS then Sol: 91 BLOCK / 43 CLEAN (68%). Sol with no Luna earlier in the same session: 88 BLOCK / 59 CLEAN (60%). Caveat: Luna and Sol often run in different sessions, so pairing is approximate; still no sign Luna clean buys a cleaner Sol. Memory agrees: `project_luna-clean-did-not-predict-sol-on-ui-races`, `feedback_luna-med-rounds-dont-block-sol` (PR #1374: 6 Luna rounds, 5 of them MED/LOW only; Sol clean first time).
- Sol reruns caused by freshness or a new commit: I could not separate these from real findings in the logs. Known mechanisms: proof is bound to the exact head and base; 24h window since PR #1069; migration apply gate 30 min; staging churn forces re-dating and new rounds (`project_staging-churn-burns-sol-rounds-use2`: 5 to 10 rounds on #1916 with no new code finding); fix commits landing after Sol (6-10 commits between reviews in the Oct data).

**F4.6 Oscillation and over-iteration are structural.** Sol reviews each head fresh with no memory of a settled trade-off (`feedback_sol-meds-oscillate`, `feedback_new-sol-high-each-round-means-simplify`: PR #1495 rounds 7-12 each a new HIGH from one lock mechanism). AGENTS.md's stop rules already exist; they fire late (round 3-5). The cap machinery itself is large: `luna-review.mjs` 39 KB with round counters, unlock flags `--after-simplify/rebase/new-approach` (that fail with exit 2 if passed on the wrong run, `project_luna-round-cap-flags`), settled-list parsing; `write-codex-push-proof.mjs` is 204 KB.

**F4.7 Failure modes (all observed).**
- Recursion: reviewer given `-C <repo>` reads AGENTS.md and starts its own review (fixed by neutral temp dir and `--ignore-user-config`, but it is why every review prompt is hand-assembled).
- Read-only sandbox on Windows cannot read any file ("blocked by policy"); the diff has to be piped on stdin, so the review sees only the diff, not callers. That explains why Luna on a fix commit misses interaction bugs (PR #1494: Sol found HIGH/MED 5 heads running while Luna was CLEAN each time).
- Verdict parsing: exactly one `CODEX_PROOF_VERDICT` line required; echoed prompt can plant a fake verdict; STDERR (where "tokens used" lives) is often replaced by "omitted, secret-shaped text", causing a false "never started". 29 Sol runs "unparseable/not clean" and 33 Luna results saying "review those files another way" in the window.
- Timeouts and capacity: Luna "Codex timed out" 8; "Selected model is at capacity" gives no verdict; usage-limit hits are handled but each is a re-run.
- Builder drift: Codex made its own second worktree and the duplicate-stamp guard blocked the commit (2026-11-29); brief now must say "Work ONLY in <worktree>".
- Guard friction on Codex-driven shell: top three hang-ups in `hangups-14d.txt` are review-proof-guard blocks (143 sessions on "direct shell access to Claude/Codex review...", 105 "directory-changing push", 93 "WRITE to .husky/.git").

**F4.8 Handoff cost.** Claude to Codex builder: the brief is rewritten each round ("Round 5/6/7... from the orchestrating Claude session") and each round re-reads the repo (about 150K context/call). Codex to Claude: Mason types "hand to Claude to merge" and the Codex thread keeps polling until Claude lands it; PR comments carry the proof ("post proof of tests so Claude has everything"). The 73 `/codex` and 27 `/codex-review` skill uses in Claude are small; the handoff itself is not the cost, the idle long thread and re-read context are.

**F4.9 Review stack depth on Codex pushes.** `ship.md` line 7: every Codex push needs a Luna xhigh review in a separate session plus a read-only Claude Opus 5.5 review, then PR checks, Sol (Sol-list), the Codex GitHub App (144 App comments on 150 merged staging PRs). Three or four independent reviewers per change; the incremental find rate of the later ones is not tracked anywhere.

## 3. Suggestions

**S4.1 CHANGE - Stop the mega-thread (fixes F4.1, F4.2, F4.3). Effort S.** Rule for Mason's own Codex use: one thread per task or PR; start a new thread when the PR is open or after about 10 turns or at about 100K context; archive when handed to Claude. Turn goal mode off for anything that waits on a person (CI, Taha). Save: most of the 2317M (estimate 1.5-2.0B tokens, about 30-40% of all Codex tokens). Risk: loses thread memory; the PR body and handoff doc already carry state ("post proofs on the PR so another session can land it"). Safety unaffected.

**S4.2 CHANGE - Move "wait for Taha / recheck CI / merge" to Claude or a scheduled check (fixes F4.3). Effort S.** Add one line to AGENT_COLLABORATION.md: Codex builds and opens the PR, posts proof, then stops; Claude (merge captain) owns the polling and landing, which AGENTS.md already says. Mason says "hand to Claude" and archives the Codex thread. Save: the 88 polling turns at about 16-24M each, estimate 1.4-2B tokens (overlaps S4.1). Risk: low; Codex never merges anyway.

**S4.3 CHANGE - Pin the interactive default and document it (fixes F4.2). Effort S.** Set Codex app threads that Mason opens to Terra/medium (or Luna/medium) for status, questions and small fixes, Sol/high only when starting a Sol-list build. Add a row to the `codex-model-tuning.md` table for "Mason's interactive thread" so the doc matches reality. Risk: lower reasoning on small questions is fine. Note this is a per-thread picker, not a config guard.

**S4.4 CUT - Luna-until-clean on Sol-list work; go builder self-check, then Sol once (fixes F4.5, F4.6). Effort S (doc change in ship.md Step 6; `luna-review.mjs` stays for optional use).** Evidence: Luna clean did not predict Sol (57% vs 60% block). Replace "Luna until clean, then Sol once" with "one self-check or one Terra/Luna round of the whole branch at most, then Sol; batch all findings into one fix commit; Sol again; stop after 3 per AGENTS.md". Save: about 1,900 Luna rounds in the window is the visible count (tokens not logged); even halving them frees Codex quota and about 10 minutes of waiting per round. Risk: Sol sees more MEDs on first run; fix cost moves to Sol, but Sol was already the real blocker. Still enforced: Sol proof gate, exact-SHA, migration apply proof.

**S4.5 CHANGE - Cap Luna at 2 rounds everywhere (fixes F4.5). Effort S.** Lower `LUNA_ROUND_LIMIT` from 6 to 2 and drop the `--after-*` unlock machinery, or simply treat round 3 as "go to Sol/Terra". 24% of branches already run 4+ rounds and the extras are mostly MED/LOW (PR #1374). Risk: some real late HIGH is found by Sol instead (it still is). Complexity removed: unlock files, flag-order traps.

**S4.6 CHANGE - Builder policy: fresh Sol/high per bounded unit, no numbered 15-round builder. Effort M (fixes F4.4).** Use the pattern that already works (bh2-* / fix-batch runs, 1 turn, about 10M): one brief per unit with ALL known findings, one builder run, one batched fix run. For a long DB slice, split it into units that fit one run instead of re-running one worktree 15 times. Keep Luna/xhigh builder only for mechanical units. Save: field-db style slices (1.3B for two items) could plausibly drop 50-70% (estimate; untested). Risk: Sol/high builder may be slower per unit; test on the next slice.

**S4.7 KEEP - Sol/high once, exact SHA, as the only gate for Sol-list changes.** It finds real HIGHs (62% of runs block) and mints the only proof guards accept. Not proposing removal.

**S4.8 MERGE - One independent non-Sol review for ordinary code (Terra), drop the extra Opus + Luna pair on Codex pushes (fixes F4.9). Effort S.** ship.md line 7 asks Luna xhigh AND Opus 5.5 for every Codex push, including docs-only. Reduce to: Terra once (already used for non-Sol-list code) plus the CI/Codex App. Save: one reviewer per Codex push. Risk: slightly less coverage on small changes; Sol-list changes keep Sol. Mark as Mason decision if he wants it, since it weakens a stated review requirement.

**S4.9 ADD - Make review spend visible. Effort S.** Drop `--ephemeral` for the three script reviewers (or append `tokens used` plus model/effort to a small log), so `usage-review` can count Luna and Sol cost. Without it nobody can tell if Luna rounds are worth it. Risk: session files grow; minor.

**S4.10 CHANGE - Make Sol rounds cheaper to re-run. Effort M.** Two cuts already identified in memory: merge staging and re-date migrations once, right before Sol; batch every fix commit before the next Sol run (stop pushing single-finding commits). Add a pre-Sol "settled list" in the PR body for named deferrals (oscillation MEDs). Risk: none to gates.

**Proposed operating model (one page).**
1. Who builds: small or ordinary: whichever app Mason is already in (one task per thread, short). Sol-list slices and long DB work: Claude orchestrator plus fresh Sol/high Codex builder per unit, one brief containing all findings. Never the same thread as the polling.
2. Who reviews: ordinary code: Terra once. Sol-list: Sol/high once at the end, one batched fix, Sol again, stop at 3 and ask Mason the business trade-off (existing AGENTS.md rule). Luna becomes optional (at most 2 rounds, only for a non-Sol-list branch where Terra is not enough). Astra only for plans and stuck design questions, unchanged.
3. Effort: Sol/high for builds and gates; Terra/Luna medium for questions and status. xhigh only where a pin already exists and has a reason; none on interactive threads.
4. How findings reach Mason: unchanged AGENTS.md channel (only business decisions stop him); numbered Sol findings he can skip stay as is.
5. Waiting for Taha/CI/merge: Claude merge captain, never a Codex thread.
Expected effect (estimates): interactive-thread cut 1.5-2.0B tokens, builder policy 0.5-1.0B, fewer Luna rounds an unmeasured but likely larger share of ephemeral spend; total about 55-70% off the logged 4829M, plus less waiting per PR.

## 4. Working well - keep

- Neutral-dir, frozen-diff, `--ignore-user-config`, stdin packet reviews: they fixed recursion and sandbox failures.
- Exact-SHA Sol proof and its 24h window; 62% block rate means it is catching things.
- Round-1 clean rate: 78 of 113 PRs that reached a clean Sol did so on the first run.
- Sol severity calibration and "owner accept" skip numbering (HIGH needs a realistic path): cut the 88% block rate toward 62%.
- `--settled` list for refuted findings; "Work ONLY in <worktree>" in briefs; Terra single final review for ordinary code.
- Short single-turn Sol/high builder runs (about 10M each) are efficient and should be the model.

## 5. What I could not check

- Real token cost of script reviews (Luna/Sol/hunt run `--ephemeral`; no logs). Per-round cost is therefore not measured; Sol interactive reviewer sessions that did log average 4.3M (18 sessions), Luna review sessions 13M (13 sessions, builder-run), which are not the script path.
- Exact dollar prices (cached vs uncached input); savings are token estimates.
- A clean Luna-to-Sol linkage per PR: sessions differ, so pairing is by Claude session and time order (approximate). Round averages per branch (2.6) are lifetime, not just the window.
- How many Sol reruns were voided only by 24h expiry or a docs/stamp commit; not separable from logs.
- Rework rate of Codex-built PRs after merge (no revert/hotfix linkage done); Taha's PRs and Mason's phone-notify/app settings.
- I did not read any auth file; thread content beyond first lines was sampled, not read in full.
