# Mixer tablet decisions (PR #3169)

## 2026-12-06 — mt-b: one id per mixer tank

**Decision (Mason, 2026-12-06, "mt-b yes"):** each mixer tank gets one id when its form opens, kept on the tablet per
login until the database confirms that tank. It is both the load id and the confirm retry key, so a lost reply, a
reload mid-save, backing out, or a retry after the 24-hour retry receipt expires can never make a second load or take
stock twice (the database keeps one load per id). Screen only; no migration. PR #3169.

## 2026-12-06 — mt-c: tank amounts are typed, not suggested

**Decision (Mason, 2026-12-06, "Start blank"):** the tablet no longer pre-fills tank amounts. Each product row starts
blank and shows the plan for the job's acres left ("Plan: 0.25 gal/ac × 40 ac = 10 gal"); the mixer types what really
went in. A suggested amount could not know the chemicals already in carried-in solution, a product the crew took out,
or a part tank, so it could take the wrong stock. The acres box and "Re-size amounts" are gone with it. PR #3169.

## 2026-12-06 — mt-a: who may correct a load stays as the contract says

**Decision (Mason, 2026-12-06, "Keep the rule"):** office (admin, sales reps with Jobs) and applicators may correct
any load until work links to it, then admin only, as `docs/plans/field-application/CONTRACT-batch-stock.md` (Who may
act) says and `correct_field_load` enforces. Limiting sales reps to their own loads was offered as a separate database
change and not chosen. PR #3169.

## 2026-12-06 — mt-d: missing leftover before the next tank is a database flag, next

**Decision (Mason, 2026-12-06, "Ship screen, DB flag next"):** the tablet ships now. A tank's leftover may still be
recorded later; when it is not recorded and the rig's next tank is confirmed, that next tank saves with no carry-in.
The screen cannot see the rig's previous load for an applicator, so a separate small database PR will flag the next
tank for office review whenever the rig's previous tank has no leftover recorded. Field loading stays off until then.
PR #3169.

## 2026-12-06 — Sol rounds 5-8 on PR #3169

**Decision (Mason, 2026-12-06, "yes run up to 8"):** Sol may run rounds 5 through 8 on PR #3169. Round 4's own bug
(a cleared product still sent) is fixed; its other two findings are the mt-a and mt-d decisions above.
