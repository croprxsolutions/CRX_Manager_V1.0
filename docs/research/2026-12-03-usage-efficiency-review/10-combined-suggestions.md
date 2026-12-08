# Combined suggestions — usage & efficiency review (2026-12-03)

Window: 11/19–12/3 (14 days). Section files 01–06 in this folder hold the evidence; IDs below (S1.x … S6.x) point to them. Cost figures are ESTIMATED Opus-relative units from the usage script, not dollars. Spot-checked by the coordinator: both "always failing" workflows show 20/20 `startup_failure`; `~/.codex/config.toml` default is `gpt-6.1-terra`/medium (so Sol/medium spend is the Codex app's per-thread picker).

## The picture in five lines
1. **Throughput is good** (~27 staging merges/day, median 4h open→merge) and the guard block rate has already halved since 11-19 (1.5 → 0.7 per 100 steps). We are not broken; we are paying overhead.
2. **Biggest Claude cost lever is not long sessions but fixed weight**: every model call re-reads a ~90K-token startup block (skill list 96K chars, 566 tool names — 229 from the `rea` reverse-engineering server — MCP instructions, agent list). That re-read is ~1/3 of all Claude cost (S1).
3. **Biggest Codex cost is two of Mason's Codex-app threads** (48% of logged Codex tokens), running Sol/medium for 9 days with goal-mode looping, used mostly to chase merges/Taha/CI — Claude's captain job (S4).
4. **Mason is a click-and-relay bottleneck**: ~37 "NEEDS MASON" asks/day, ~55% process questions (Sol round caps, wording, overrides) not business decisions; 192 Slack sends each needing a click (S6).
5. **Over-built areas**: ~19 of 25 repo commands unused in 14 days, mirrored 3×; ship.md 42 KB and guardrails doc 233 KB; 1,937 changelog fragments; ~16 of 18 recent version tags are hotfixes, ~5 just doc stamps; two workflows that never start (S3, S5).

## Tier A — do first (high value, low risk, no gate weakened)
| # | Change | Saves / improves | Source |
|---|---|---|---|
| A1 | **Lean CRX startup profile**: disable MCP servers CRX doesn't use (`rea`, PDF_Tools, Gmail, Drive, computer-use; Slack only in captain), disable unused plugin skills (design, marketing, cowork). Measure first with `/context`. | est. 3–6% of all Claude cost, faster sessions | S1 lever 1, S5.7 |
| A2 | **Codex app hygiene**: one short thread per task; no goal mode while waiting on people; Mason stops chasing merges/Taha/CI in Codex — Claude captain does it; pin interactive default (Terra or Luna medium) and document it. | est. 40–50% of logged Codex tokens | S4.1–S4.3 |
| A3 | **Quiet watchers**: GitHub-watcher scripts wake the model only on actionable events (conflict, real failure, READY), batched per ~10 min; one peer message per milestone. Replace CI-monitor/PR-readiness helper sessions with a plain script. | est. 7–12% of Claude cost | S1 levers 2–3 |
| A4 | **Delete/repair the two always-failing workflows** (`coderabbit-final-review.yml`, `phase3-private-artifact-containment.yml`; ci.yml already runs the containment). Remove dead `e2e-smoke`; path-filter skip-heavy workflows. | permanent red noise on every PR gone; ~800 junk runs/11h | S3.1, S3.5 |
| A5 | **Stop sending process asks to Mason**: agents decide Sol round caps / wording / skip-or-fix on non-business findings themselves; only real business decisions get NEEDS MASON. | est. halves daily prompts | S6.7 |
| A6 | **Fix guard false positives** (same protection, fewer blocks): worktrees under `.claude/worktrees` not treated as protected `.claude`; read-only commands may name proof files; `.claude/hooks` write-block only on real writers; bash-safety parses commands not quoted text (allow scratch `rm -rf`, `git reset --hard` on clean tree); merge gate reads only the real `gh pr merge`. | ~250+ blocks/week | S2.1–S2.4, S2.7 |
| A7 | **Disable Impeccable's SessionStart hook for CRX** (times out 167/167, 5 s+ every start). User-level — Mason's OK. | ~85 timeouts/week, faster start | S2.5 |
| A8 | **MEMORY.md under 4 KB**, dated lines self-expire (agent-health check); archive stale memory files after a reference check. Expired 12-02 freeze line still loads every session. | cleaner context, fewer stale-rule mistakes | S5.1, S5.2, S5.11 |

## Tier B — next (medium effort, or needs Mason's business call)
| # | Change | Note | Source |
|---|---|---|---|
| B1 | **Codex review model**: Sol-list work → skip Luna-until-clean, go to one Sol at exact SHA + one batched fix round; cap Luna at 2 rounds for ordinary work. Evidence: after a Luna "clean", Sol still blocked 57% vs 60% with no Luna — Luna isn't predicting Sol. | Sol gate unchanged (Always-kept) | S4.4–S4.5 |
| B2 | **Fresh Sol/high builder per bounded unit** instead of 15-round Luna builders (field-db 2.1: 20 sessions, 838M tokens). | | S4.6 |
| B3 | Drop the extra Luna + Opus pair on every Codex push, keep one Terra pass. | **Mason decision** (weakens a stated review step, not a gate) | S4.8 |
| B4 | **Doc stamps & bot tweaks stop being hotfixes to main**: fold into weekly release or CI-generated; roll up changelog fragments after each release. | fewer main PRs/tags; release PR shrinks from 884 files | S3.2, S3.3, S3.7 |
| B5 | Lighter CI on post-merge staging pushes; skip Windows/regression jobs on docs/test-only PRs; "Migration stamps" non-failing on staging PRs. | wait time, red noise | S3.4, S3.6, S3.8 |
| B6 | **Cut ~9 zero-use commands + 3 workflow hunts**; merge the review family into `codex` + `codex-review`; skill mirrors become stubs. | instruction load, maintenance | S5.4–S5.6 |
| B7 | **One approval list (AGENTS.md only)**; split ship.md into load-on-demand parts; shrink guardrails doc (changelog content out). | contradiction risk ↓, context ↓ | S5.9, S5.10 |
| B8 | **Taha**: one shared lane board + one weekly sync doc; fixed batch-review window (pushes finished first so approvals aren't dismissed); 4h hold only on files actually in his lane; retire Taha-lane guard stack at 12-15 (keep branch-push guard + his Approve). | lane-gated PRs wait ~5× longer (12h vs 2.4h median) | S6.1–S6.5 |
| B9 | Template-limited Slack posts without a click each. | **Mason decision** (outward messages) | S6.6 |
| B10 | Hook dispatcher: merge per-call hooks into one router per event; security hooks stay safe under load. | stall-day timeouts; closes a load-related safety gap | S1 lever 6, S2.6 |

## Keep (paying off)
Sol/high exact-SHA gate on Sol-list paths; Taha's Approve on his lane; teammate-comment and green-check merge gates; GitHub rulesets `protect-main`/`protect-staging`/`release-next`; plan-contract (cap the challenge to one pass, S6.9); wrap-session, retro, handoff, compact (cheap, ~1% of cost); codex-review, security-review; irreversible-action skills. Agent comments on Taha's PRs are low and fine (16 vs 62 CodeRabbit). No merge queue needed.

## Disagreements / uncertainties between sections
- Hook timeouts: S1 counted 1,472; S2 says 1,175 and that 1,472 included Ponytail SessionStart runs. Treat ~1,175 as real.
- "Guards run from stale C:\CRX_Manager" (SessionStart banner) — S2 found hooks load from the session's own worktree; only 20 of 1,515 blocks came from main checkout. The banner wording itself is misleading.
- Script-run Codex reviews use `--ephemeral`, so Luna/Sol review token cost is invisible; Codex totals are an undercount (S4.9: log them).
- No dollar figures anywhere — all units are estimates.
