# 2026-12-06 · Mixer tablet: one id per tank, amounts typed not suggested

**mt-b (Mason, 2026-12-06, "mt-b yes"):** each mixer tank gets one id when its form opens, kept on the tablet per
login until the database confirms that tank. It is both the load id and the confirm retry key, so a lost reply, a
reload mid-save, backing out, or a retry after the 24-hour retry receipt expires can never make a second load or take
stock twice (the database keeps one load per id). Ends the lost-reply finding that came back in Luna rounds 1-2 and
Sol rounds 1-2. Screen only; no migration.

**mt-c (Mason, 2026-12-06, "Start blank"):** the tablet no longer pre-fills tank amounts. Each product row starts
blank and shows the plan for the job's acres left ("Plan: 0.25 gal/ac × 40 ac = 10 gal"); the mixer types what
really went in. A suggested amount could not know the chemicals already in carried-in solution, a product the crew
took out, or a part tank (Sol round 3 HIGH 1, 2 and 4), so it could take the wrong stock. The acres box and
"Re-size amounts" are gone with it.

**mt-a (orchestrator, 2026-12-06):** office (admin, sales reps with Jobs) and applicators may correct any load until
work links to it, then admin only, as `CONTRACT-batch-stock.md` (Who may act) already says. Sol rounds 1-2 raised it;
Mason's recommended answer was to keep the rule; Sol round 3 did not raise it again.
