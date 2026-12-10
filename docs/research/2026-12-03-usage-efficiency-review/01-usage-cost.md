# Section 1 - Claude usage and cost drivers (11/19 - 12/3, 2026)

All cost numbers are ESTIMATED Opus-relative units from the usage-review script (input x1, cache write x2, cache read x0.1, output x5, same rate for every model). They are not dollars. Because every model is priced the same in these units, they UNDERSTATE the real saving of moving work to a cheaper model. Shares are of the 3047M total.

## 1. Summary

- Cost tracks the number of model calls times the size of the context re-read on each call. Cache re-reads are 65% of cost; the average call re-reads about 165K tokens (20.0B cache-read tokens / 122,857 calls). Session length itself is not the cause: sessions over 8h and short ones both run about 26-27 calls per message Mason types.
- The fixed startup block (about 90K tokens on the first call of every session, median 91K) is roughly 55% of that 165K average. So about one third of ALL cost is re-reading the same startup block. Most of it is tool/skill/MCP listings, not instructions.
- Notices that wake a session (task, peer, CI, side-session) start about 49% of the costliest turns. The worst offenders are the "merge captain" sessions, which are woken every 3-8 minutes by a Monitor watching GitHub; a third of those wake-ups end with no tool call at all.
- Lowering the compaction window, restarting captains, and cutting /wrap-session or /retro are small levers (each 1-5%). Hook timeouts are a time and reliability problem (about 6 hours of stalls), not a token problem.
- Biggest realistic saving: lean startup profile (3-6%), quieter captain watchers (5-8%), fewer separate watcher sessions (2-4%), cheaper model for pure routing/watching sessions (1-3% in units, more in real price).

## 2. Findings

**F1.1 - The startup block is the largest single cost, and it is mostly listings.**
- First-call context: p5 56K, p25 88K, median 91K, p75 93K (777 sessions; 95th percentile 240K are resumed sessions). Cost by context size: under 100K = 5%, 100-200K = 58%, 200-300K = 36%, over 300K = 0%.
- In a recent session (7a0f9124, 12/1) the startup attachments were: skill listing 96K chars (122 entries), tool-name list 69K chars (566 deferred tool names), MCP instructions 23K, agent listing 19K, versus only 29K chars of real instructions (user CLAUDE.md 7.0K, project CLAUDE.md 3.1K, AGENTS.md 10.9K, MEMORY.md 7.1K). Note the deferred-tool record stores each name twice, so the raw char counts overstate tokens by up to 2x; the proportions are the point.
- Of the 566 tool names: rea 229, PDF_Tools 43, two Supabase servers 37 + 29 (one is the plugin copy, one is the production MCP), Gmail 31, Slack 30, Chrome 20, computer-use 27, Drive 15, ccd_* 38. None of rea, PDF, Gmail, Slack, Drive is used for ordinary CRX building. Settings already switch many plugin skills off (`skillOverrides`), so the skill listing is partly trimmed; the MCP servers are not.
- Impact (estimate): trimming 8-12K of the 90K floor removes about 9-13% of the floor's share of re-read cost, roughly 3-6% of total cost, and also shortens every first-call write (a fresh session writes about 90K tokens at 2x = 180K units; 777 sessions = about 140M, 4.6% of total, just to start).

**F1.2 - Long sessions are a symptom, not the cause; most cost is autonomous.**
- Sessions over 8h: 243 sessions, 66% of cost (146 at 8-16h = 35.8%, 79 at 16-48h = 25.7%, 18 at over 48h = 4.9%). But they hold 82,585 of 122,857 calls and 27.5 calls per Mason message, versus 26.1 for sessions under 8h.
- 518 sessions where Mason typed 5 or fewer messages hold 34.9% of cost. Sessions over 8h with 15 or fewer Mason messages: 184 sessions, 43.7%.
- Top 25 sessions are only about 15% of cost (largest 1.1%), so there is no single runaway session; the cost is spread across many captain/orchestrator/lane sessions.
- Average long session: 340 calls, 2.1 compactions, 12 Mason messages. Context is capped by auto-compaction (peak context is 264-268K in all top sessions; `autoCompactWindow` is 300000 in `C:\Users\mason\.claude\settings.json`; deep mode is OFF, good).

**F1.3 - Captain, coordinator and CI-monitor sessions are woken by their own polling.**
- 57 sessions with 50 or more notices hold 4,759 of about 10,300 notices and 27.7% of cost. 264 sessions with zero notices hold only 4.6%.
- Titles: "MERGE CAPTAIN" (29 sessions, 7.9% of cost), "Merge-hold orchestrator" 1-4 (about 4%), "CI monitor + PR readiness for merge captain", "Staging CI monitor for merge captain".
- In the three sessions with 100+ task notices, 378 of 420 task notices were "Monitor event" lines from watcher scripts named like "new staging PRs + Taha review changes (CRX)", "PR events only, 5-min poll", "actionable staging PR events". Median gap between events 3-8 minutes.
- Measured on those three sessions (every turn started by an event, usage counted once per API message): Monitor-event turns 380, average 1.9 calls and about 39K units each, 14.8M total, which is about half of those sessions' cost. 33% of Monitor-event turns used no tool at all (the model just acknowledged and went back to sleep). Peer-message turns: 76, 2.9 calls, 59K units each. Notice-started turns that do work (task completion) average 4.2 calls and 86K units.
- Across all sessions the cost-by-trigger table says: background-task-notice 28%, peer-message 14%, ci-monitor-event 4%, side-session-notice 3% = 49% of the costliest turns (not all avoidable: many are real failures or completions).
- Peer traffic: 4,080 peer messages in the window; one captain received 190 (a 13h session), another 178.

**F1.4 - Helper-session pattern multiplies the startup floor.**
- 324 agent-written session briefs (spawned sessions) = 9% of costliest-turn starts; 2,546 side-session notices; 70 PRs touched by 3 or more sessions (#2267 by 9; #1985, #1989, #1990, #2010, #2045, #2048, #2352, #2639 by 6 each). The captain/helper rule in memory (`feedback_captain-delegates-pr-work-keeps-thread-clear`) tells the captain to hand Sol runs, CI waits and fixes to a helper session, so each PR passes through author + CI-monitor + captain (+ Sol reviewer) and each of those carries its own 90K floor.
- I could not price the duplication exactly: the transcripts do not say which of the 3+ sessions on a PR were needed. Fresh-session startup alone costs about 180K units per helper; 324 spawned briefs = about 58M (about 2% of total) before any real work.

**F1.5 - Compaction costs about as much as it saves, so window tuning is a small lever.**
- 891 compaction records, 159 typed /compact, 823 compaction-resume turns = 9% of costliest-turn starts, about 330K units per resume (rebuilding the 90K block at 2x plus the summary).
- Rough model: a 200K window would cut average re-read size on the 200-300K bucket (36% of cost) but add roughly 500 more compactions at about 330K each (about 5% of total). Net saving about 3-5%, with uncertainty; 800K (deep mode) would multiply per-call cost by about 2.5x, so keep it off except for deliberate money/migration audits.

**F1.6 - Models and effort are already mostly cheap-ish; the expensive part is where Opus is used for pure routing.**
- Calls by model: Opus 115,385 (94%), Sonnet 7,020, Haiku 389. Effort: medium 113,377 (92%), high 9,416, low 1. `CLAUDE_CODE_SUBAGENT_MODEL` is Sonnet in user settings, so subagents (13.6% of cost, 565 subagent files across 176 sessions) are on Sonnet by default.
- Because the units price all models alike, the 94% Opus share means the real bill is more Opus-heavy than the unit shares suggest. Sessions that only watch, route and merge (monitors, CI-readiness helpers) are on Opus too.

**F1.7 - /wrap-session, /retro, /handoff are cheap per run; they are not a cost lever.**
- Slash-started turns: wrap-session about 1% of costliest-turn cost (381 runs, so roughly 80K units each), retro about 0% (89 runs). 381 wrap-sessions over 777 sessions is 0.49 per session (baseline 0.62, improving). The Stop hook "Before finishing: THIS session edited code files" fired 37+ times, adding a forced extra turn each time, still small.
- 159 /compact and 75 /handoff are similarly small. Their value (not losing work) outweighs the cost.

**F1.8 - Hook timeouts: 1,472 timeouts, nearly all from machine overload, with a safety side effect.**
- By event: PreToolUse:Bash 608 (of 78,591 Bash calls = 0.8%), SessionStart:startup 419, PreToolUse:Write 120, PreToolUse:Edit 108, SessionStart:resume 66, SessionStart:compact 54, Stop 56, UserPromptSubmit 21.
- Sampled by script across the window's transcripts: the 5-second desktop-app step "Preparing build session" timed out 184 times (average 8.1s); unnamed 10-second command hooks timed out about 480 times at an average of 14-14.5s; 15-second hooks about 100 times at 18-25s; a 30-second hook 14 times at 32.5s. Hooks overrun their limit by 40-60%, which points to CPU starvation (median 10, peak 45 sessions active in the same hour, plus Docker), not slow hooks.
- Measured idle on this PC: each hook costs 110-290 ms (bare `node -e 0` is 156 ms), session-staleness about 1.0 s. A single Bash call runs about 12 separate node processes (project: bash-safety, codex-push-guard, merge-guard-launcher, review-proof-guard, unattended-autopilot, posttool-router; user: bash-safety, record-touched-files x2, root-folder-guard, crx-root-session-warning, session-size-sentinel). Idle that is a fraction of a second; under load it is where the 14-second stalls come from. Total stall estimate: 1,472 x about 14s = about 5.7 hours across the window (estimate), no token cost.
- Risk note: Under heavy machine load some guards may not block as intended (details kept out of this public repo until fixed; see the held item B10).
- `worktree-cleanup.mjs` is already `async: true` so it no longer blocks starts.

**F1.9 - Waiting is not a cost.** 1,365 `sleep` commands = 19.4h of 5,722 session-hours (0.3%, down from 2.1% in the baseline). 1,976 watch/until loops are the same watching idea as F1.3, charged through notices, not through sleep.

## 3. Suggestions

**S1.1 - ADD a lean startup profile for CRX sessions (fixes F1.1).** Turn off the MCP servers that CRX work does not use (rea, PDF_Tools, Gmail, Slack, Drive, computer-use, claude-in-chrome unless a UI check is wanted; keep one Supabase route and name its production risk) either in the project's disabled MCP list or by a project-level settings override, and set unused plugin skills to off/name-only. Also stop the agent listing carrying agents nobody uses. Saves about 8-12K tokens per call and per first call: about 3-6% of total cost (estimate). Risk: a rarely needed tool is one `/mcp` toggle away; no safety gate lives in these tools. Effort: S. First step: ask for a `/context` read in one fresh session to get the exact token split before cutting.

**S1.2 - CHANGE the captain watchers so they wake the model only when there is something to do (fixes F1.3).** Make the watcher scripts the decision-maker: filter to "actionable" events only (conflict, real failure, READY), and combine events that arrive within about 10 minutes into one message. Remove the "peer message per event" habit: captains and helpers send one message at a milestone, not one per status. Saves an estimated 5-8% of total cost (the 57 notice-heavy sessions are 27.7%; about a third of Monitor wake-ups did nothing, and Monitor events are about half of those sessions' cost). Risk: a delayed merge-ready wake-up by a few minutes; nothing safety-related. Effort: M. Evidence for the target: three captain sessions, 380 Monitor-event turns, 33% with no tool call.

**S1.3 - MERGE the CI-monitor and PR-readiness helper sessions into a script (fixes F1.3, F1.4).** "CI monitor + PR readiness for merge captain" and "Staging CI monitor" sessions are LLM sessions doing polling and routing (158 and 107 task notices respectively). A plain script that posts the result to the captain's inbox does the same without a 90K-floor model session. Saves 2-4% of total cost (monitor sessions plus about 58M of helper startup). Risk: the Sol and Taha-hold checks must stay with a model; only the watching moves. Effort: M.

**S1.4 - CHANGE the model for pure watch/route sessions (fixes F1.6).** Run monitors and CI-readiness helpers on Sonnet (or Haiku for a script-like helper) with medium effort. Keep Opus for merge decisions, plan-contract, anything on Mason's money/inventory/migration paths and every review (per CLAUDE.md: never lower effort or model on money, security or migration work). Saves about 1-3% in units; in real prices more, because Opus calls are 94% of all calls (the price ratio is not in the data, so I cannot give a number). Risk: weaker routing judgement; mitigate by keeping the final merge in the Opus captain. Effort: S.

**S1.5 - ADD a "wake budget" to long-lived sessions (fixes F1.3, F1.2).** When a session passes about 150 notices or 500 calls, it writes a short state note and ends; the next job starts fresh from the note. This is mostly a guard against the 25 MB transcript cap and handoff mess (already hit twice per memory `feedback_new-jobs-start-in-fresh-sessions`), and a small direct token win, because compaction already caps context at about 267K and drops it near the floor. Do not expect big savings from restarts alone (est. under 2%). Effort: S.

**S1.6 - TEST, do not roll out: a 200K compaction window on watcher sessions only (fixes F1.5).** Use `/autocompact 200000` for one captain for a day and compare cost per call. Estimated net 3-5% on those sessions, could be zero. Keep `autoCompactWindow` at 300000 globally and deep mode off. Effort: S.

**S1.7 - CHANGE hook cost under load (fixes F1.8).** (a) Combine the 6 project and 6 user PreToolUse/PostToolUse hooks that run on every Bash call into one router per side (each node start is about 150 ms idle and much worse under load), keeping every check inside; (b) raise the timeout of the 10-second hooks to 20-30 seconds or have session-start hooks that gather context run async; (c) make security hooks safe under load. Saves roughly 5-6 hours of stalls per two weeks and closes the load-related safety gap; no token saving. Risk: merging hooks must not drop a check; the existing hook tests must pass. Effort: M. Not touching the "always kept" gates.

**S1.8 - KEEP /wrap-session, /retro, /handoff, /compact (fixes F1.7).** At about 1% together they are cheap insurance. If anything, the one cheap tweak is to run /retro only on request instead of at the end of every long session (about 0% saving, so low priority).

**S1.9 - KEEP the 300K window, medium effort default and Sonnet subagent default.** Already the cheapest sensible settings found.

## 4. Things that are working well - keep

- Medium effort on 92% of calls; Sonnet as the default subagent model; deep mode off (300K window).
- Waiting share fell from 2.1% to 0.3%; cost per Mason message fell from 1.0M to 0.7M; guard blocks per 100 steps 1.89 to 1.47; wrap-sessions per session 0.62 to 0.49.
- No single runaway session (top 15 = 12% of cost); sessions peaking over 400K context hold 0%.
- Dedupe in the usage script is correct (counting every log line would have inflated cost 1.97x).
- `worktree-cleanup` async fix; the merge-guard launcher's deny-on-failure design.
- Captain rules "never stuck on one PR" and "no big context in the captain thread" are sound; the issue is the wake-up rate, not the rules.

## 5. What I could not check

- Real dollar cost or the Opus/Sonnet/Haiku price ratio (units are uniform by design).
- Which hook names sit behind the unnamed "command hook N" timeouts; the transcript records only the order number. Idle timing was measured on this PC, not under the 45-session load.
- Whether each individual wake-up was avoidable; I measured the "no tool call" share on only three captain sessions (the three with 100+ task notices), not all 57.
- The exact token split of the startup block (I used character counts of the logged attachments; a `/context` read would give tokens).
- Cost of the PR duplication, per PR: the 70 PRs touched by 3+ sessions are listed in the JSON but I did not price each one.
- Codex-side cost (Section for Codex is separate; the 4,829M tokens there are not in these units).
- Notice counts per session come from my own scan (task 5,730, CI 489, peer 4,080) and differ slightly from the script's totals (5,661 / 1,113 / 4,047); the CI count in particular is lower because I counted only records that start the text with the event tag.
