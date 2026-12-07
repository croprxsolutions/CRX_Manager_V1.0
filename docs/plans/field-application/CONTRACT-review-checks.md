# Behavior contract: review checks and `field_job_usage` (slice 2.5)

**Status: draft v2 for review (2026-12-07, lane C of `NEXT-STEPS-2026-12-07.md`). Docs only; nothing here authorizes building.** The money questions for Mason are at the end; the build waits for his answers. Design: `SPEC.md` stage 8 and section 8.1. Billing rules that consume this: `CONTRACT-field-billing.md` B1, B2, B3, B6, B12, B14. Loads: `CONTRACT-batch-stock.md`. Work entries and the close function: `docs/plans/2026-11-29-field-work-entries-CONTRACT.md` (2.2). Numbers: `SCENARIOS.md` S1, S5, S14–S17, S20, S24, S35. Made-up numbers only.

Read at `origin/staging` `fa847c88d`. When this file and `SPEC.md` disagree, `SPEC.md` wins, except where this file names the newer owner decision it follows (1.4).

## Facts (checked in code at `fa847c88d`; re-check read-only before building)

- F1 Loads (`20270413210000`): `field_loads` holds `finished_gallons`, `water_gallons`, `carried_in_from_load_id`, `carried_in_gallons` (fixed when the carry is taken), `carried_in_taken_by_load_id`, `leftover_gallons`, `leftover_disposition` (`ran_dry` | `carried` | `to_tote` | `none`), `leftover_recorded_revision_id`, `current_revision_id`, `requires_review`, `review_flags`. `field_load_inputs` per revision holds `input_amount`/`input_unit`, `stock_amount`/`stock_unit` (null with `conversion_missing` when no conversion), `rate_per_acre`/`rate_unit`, the source snapshot (`source_customer_supplied`, `source_vendor_id`, `source_vendor_name`), `warehouse_id`/`stock_location`, `substitute_for`, `originating_job_id`/`originating_job_chemical_id`. A revision holds the load's full contents; carried-in chemical is never stored in a revision. One leftover per revision; once another load has claimed a carry, the claimed amount stays fixed (`BUILD-PLAN.md` › Round 13).
- F2 Carried mix (`_field_load_carried_mix`, re-emitted in `20270417120000`): carried product = carried gallons ÷ the source's (finished + carried-in) gallons × the source tank's product, walked up the carry chain (depth ≤ 100), from each load's **current** revision; it groups by more columns than product and source (rate, names) and skips unconverted inputs; it does not cap the ratio at 1. `CONTRACT-batch-stock.md` §2 says "÷ finished gallons"; the whole-tank divisor is the rule (the same number when nothing was carried in, as in S15/S17).
- F3 Block adds after mixing (Mason 2026-12-06, `docs/manual/decision-log.d/2026-12-06-pr3027-luna-cap-fix-gaps.md`): every add on a batch load is refused; a load's revisions are one confirm plus corrections. `FIELD_JOB_CLOSE_MID_TANK_ADD` stays as a guard. S14's add half is out of scope until adds come back.
- F4 Work (2.2, `20270417120000`): one pass = one `job_applied_records` row with one `job_applied_record_fields` row; `job_applied_record_segments` (load, `sprayed_revision_id`, `applied_acres > 0`) link a pass to its tanks; `review_decision = 'removed'` passes never count; `spray_date` = Central date of `start_at`; the pass snapshots the job's carrier rate. `close_field_job` is the only route to `completed` for a sprayed batch job (`end_field_job_unsprayed` for zero acres). It locks the job's loads **and their upstream carry chain**. Current refusals (all `FIELD_JOB_CLOSE_`): `MISSING_FIELD`, `ACRES_LEFT`, `SEGMENTS_REQUIRED`, `HISTORY_TOO_LONG`, `DUPLICATE`, `CARRIER_RATE_REQUIRED`, `CARRIED_UNIT`, `STOCK_UNIT` (skips Customer-supplied inputs), `MID_TANK_ADD`, `MEASURED_DOSE_REQUIRED` (needs a carrier rate and finished + carried-in > 0), `LEFTOVER_TOO_LARGE`, `TICKET_FILED`, `LEFTOVER_REQUIRED` (leftover recorded **for the current revision**), `ZERO_ACRES`. The 2.2 contract reserves "label-max, settle, waste and 5% checks" for 2.5. The legal dose per pass is 2.2 settlement 16: amount ÷ ((finished + carried in) ÷ the pass's carrier rate).
- F5 Tank check (#3188, `20270419170000`; screen #3286): a crew save is never refused by the tank check; a tank whose sprayed gallons exceed gallons used × 1.10, or with a used ≤ 0 and sprayed > 0, or with an unrated pass, is a mismatch for every job whose passes sprayed it or a tank downstream of it; close refuses `LEFTOVER_TOO_LARGE` until an office user accepts it. Its acceptance hash covers gallon figures, the carry source and sorted segment values, not chemical contents. #3188 goes live only with or after #3286 (Mason 2026-12-07). **2.5 does not change it.**
- F6 Phone tank rules (#3265, `SPEC.md` stage 6 item 5a): the phone refuses a tank "used" (acres × rate + gallons left, counting jobs on that applicator's phone) more than 5% over "held" (finished + carried in), and asks for a tick when a finished tank is more than 5% short. It also refuses a start before the tank was mixed, and allows a phone clock 5 minutes ahead for future times. Screen rules; the database stays flag-only (F5).
- F7 Prices: 2.2 stores `field_job_price_snapshots` (per job and product, `unit_price_cents`, NULL = unpriced) and `field_job_service_rate_snapshots`. Locked quote/booking prices and office price edits are the slice 3 engine's (B6). No crew reader returns money.
- F8 Units (#3204, `20270419190000`): grams and milligrams have dry-ounce factors (`_unit_factor_oz('g','dry')` = 0.03527396). The load converter `_field_load_convert_to_stock` converts through `unit_conversions.factor_oz` and never fluid ↔ dry. #3204's four-place rounding and "rounds to zero is refused" rules belong to the standalone field invoice writer only.
- F9 Label maximum: `products.max_label_rate`, `max_label_rate_unit` (unit guarded readable by `20270419150000`).
- F10 KI-185 (#3242, open, waits for Taha's Approve; read from its diff only): for legacy `at_completion` jobs, completion and the legacy transfer use `planned quantity × sprayed acres ÷ planned acres` from the job's `application_record_fields`; batch-path jobs are refused by its completion and transfer.

## 1. Outcome and authority

**Outcome.** Read-only functions say how much of each product each batch job used, per load, field, spray date and pass, from what went in the tank; the office review shows planned vs mixed vs billed with the checks below; `close_field_job` gains the 2.5 checks; the slice 3 engine prices only from these functions and never recomputes them (B2). Service acres are not part of usage: the engine counts them once per pass from the work entries (B2, M8).

### 1.1 The usage key

A **usage key** is (load, product, Customer-supplied yes/no, source vendor id, stock location, stock unit), compared null-safe (an ordinary CRX line has no vendor). Current-revision inputs and the carried-in mix are both aggregated to this key before anything is joined (rate, rate unit and display names are not part of it). Two inputs of one product differ only by source or stock location (2.1).

### 1.2 How usage is worked out (per load and key)

Exact arithmetic is `numeric` at a fixed **12 decimal places**; every division is rounded half up to 12 places at the step named below, and the rounded value is the one figure every later step and every other reader uses. Nothing is rounded to fewer places before the engine's once-per-job cents (B3).

| Quantity | Rule |
|---|---|
| **Held** | finished + carried-in gallons |
| **Put in** | the load's current revision inputs (F3), in the stock unit |
| **Carried in** | the carry's transferred product (below), from the load it took the carry from |
| **Mixed** | put in + carried in |
| **Carried out** | if another load has taken this load's carry: that load's `carried_in_gallons`; if not yet taken: the recorded `carried` leftover (shown as **outstanding carry**). Transferred product = mixed × min(gallons, held) ÷ held, rounded to 12 places, worked out by **one helper** from the source load's figures; the taking load's carried-in calls the same helper with the same inputs, so both sides always hold the same number and a carry never creates or loses product |
| **To tote** | `to_tote`: mixed × min(gallons, held) ÷ held, rounded once |
| **Leftover counts** | only when `leftover_recorded_revision_id` = the current revision; otherwise nothing is subtracted and the load shows **leftover not recorded** (close already refuses it, F4) |
| **Raw used** | mixed − carried out − to tote (never below 0; `ran_dry` and `none` subtract nothing) |
| **Used** | the current measured adjustment (1.5) when it is current, else raw used |
| **Allocated** | each active segment on the load, from **any** job, gets used × segment acres ÷ the load's active segment acres, rounded **down** to 12 places; the segment with the most acres (ties: earliest pass start, then lowest segment id) takes the rest. So allocations add up to used exactly |
| **Unallocated** | a load with used > 0 and no active segment acres: all of used, once, as a load-level figure (Question 1) |

- A held of 0 (a dry load with no water) cannot carry or tote anything (min(·, 0) = 0); allocation still works by acres.
- A gallons figure above held is capped for product, never for the record: the gauge stays as entered and keeps its existing flag.
- Unconverted inputs: an unconverted CRX input has no stock amount, so usage returns its entered amount and unit with a `conversion_missing` marker and no stock-unit quantity; close refuses (`STOCK_UNIT`). An unconverted **Customer-supplied** input (not refused by close, F4) returns its entered amount and unit; it bills $0 and takes no stock, so no stock unit is needed; the legal record and reports show it as entered. A carried chain holding any unconverted input is refused at close (`CARRIED_UNIT`).
- Customer-supplied keys are returned like any other (dose, legal record, reports); the engine bills them $0. Other vendor keys are ordinary CRX sales (2026-11-29).
- Usage reads each load's **current** revision; the legal record keeps reading the sprayed revision's correction chain (2.2 settlement 16). They answer different questions and may differ after a correction.

### 1.3 What the readers return

- `field_job_usage(p_job_id)`: one row per (this job's active segment, usage key): segment id, pass id, load id, field id, spray date, segment acres, the key, **allocated quantity** (stock unit, 12 places), markers (`conversion_missing`, `leftover_not_recorded`, `outstanding_carry`, `adjustment_out_of_date`). Only `allocated quantity` and `segment acres` may be summed. The engine's per-job, per-field and per-spray-date totals are sums of these rows.
- `field_job_load_usage(p_job_id)`: one row per (load on this job, usage key): held, put in, carried in, mixed, carried out, to tote, raw used, used, the current adjustment, load active acres, **this job's allocated total**, unallocated (on the load row, never split into jobs or fields), and the load's **usage version** (1.6).
- No money in either. Batch jobs only: an `at_completion` job returns no rows (section 4).
- `get_field_job_review(p_job_id)`: the office review (1.7–1.9), the only reader with dollars.

### 1.4 Tank gallons (which tolerance rule owns what)

For a load: **held** as above; **sprayed** = Σ active segment acres × that pass's carrier rate, over every job; **leftover** = recorded leftover gallons for the current revision (0 for `ran_dry`/`none`).

| Rule | Measure | Outcome | Owner |
|---|---|---|---|
| Phone save | (sprayed + left) vs held, jobs on that applicator's phone | > 5% over: refused on the phone; > 5% short: the applicator ticks | #3265 (screen) |
| Over-sprayed | sprayed vs held − leftover, every job; also upstream tanks | > 10% over, used ≤ 0 with spray, or an unrated pass: close refused until accepted | #3188 (database, built; unchanged) |
| **Unaccounted solution (waste)** | (held − sprayed − leftover) ÷ held | ≤ 5%: nothing. **> 5%: waste flag** (1.8) | **2.5** |

A held of 0 skips the gallon measures. `SPEC.md` stage 8's "Leftover recorded" row describes one two-sided 5% gap; the over side has since been decided as #3188's 10% (Mason 2026-12-06, newer), so the 5% applies to the unaccounted side only. Fixing that SPEC row is the docs-drift follow-up in `NEXT-STEPS-2026-12-07.md` › Other (this lane was told not to edit `SPEC.md`).

### 1.5 Office actions added by 2.5

All `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `p_idempotency_key text` required through the shared receipt (`check_idempotency_intent`). A retry is the same key, actor, operation and payload and returns the first result; the same key with anything different is refused. Every action re-reads under the locks of 1.6, checks what the screen saw, and refuses `FIELD_REVIEW_STATE_CHANGED` ("someone changed this; reload") when it differs. The server derives every number.

| RPC | Does | Who (Q2) | Stored (append-only; who, when, reason) |
|---|---|---|---|
| `adjust_field_load_usage(p_load_id, p_key jsonb, p_measured_quantity, p_expected_adjustment_id, p_expected_usage_version, p_reason, key)` | Sets one key's **used** to a measured figure in the stock unit (B03). The key must exist on the load. `p_measured_quantity` must be finite, ≥ 0 and ≤ raw used (Q3); NULL clears it. Never moves stock (stock left at confirmation; a wrong confirm uses `correct_field_load`, which also fixes stock). Every new request appends a row, even with the same value. | Q2 | `field_load_usage_adjustments`: load, key, measured, raw used and usage version at the time, the row it replaces |
| `approve_field_load_waste(p_job_id, p_load_id, p_expected_usage_version, p_reason, key)` | Optional. Clears the waste flag for that state (D11). Billing is unchanged (waste bills by default, 2026-11-24 o); to bill less the office uses the adjustment. | any office role (D11) | `field_load_waste_approvals`: one row per (job, load, usage version), unaccounted gallons |
| `save_field_label_max_note(p_job_id, p_record_id, p_product_id, p_expected_comparison, p_note, key)` | Records what happened when a pass's filed rate went over the label maximum (G6). The legal record keeps the actual rate. | any office role | `field_label_max_notes`: pass, product, the filed rate, label max and units compared |
| `settle_field_load(p_load_id, p_expected_usage_version, p_leftover_gallons NULL, p_disposition NULL, p_reason, key)` | Settles a shared load by hand (Sol 6). If a leftover is recorded for the current revision, the sent leftover must be null or equal it, and only the settlement is appended. If none is recorded, it records the sent leftover through 2.1's leftover logic in the same transaction. A different reading is refused (`FIELD_LOAD_SETTLE_LEFTOVER_DIFFERS`): use the correction path. | Q2 | `field_load_settlements`: load, revision, leftover, usage version |
| `set_field_review_tolerance(p_name, p_pct, key)` | Sets `field_unaccounted_tolerance_pct` or `field_rate_check_tolerance_pct` (default 5). 0 < pct ≤ 25, finite. | admin | the `app_settings` row plus an audit row |

- **Effective adjustment:** the latest row per (load, key) whose recorded usage version (excluding the adjustment itself) equals the load's current one. When the load changes (correction, gauge, carry, segment), the adjustment stops applying, raw used applies, and the review shows "measured adjustment out of date" with both figures. No close blocker; the office may re-enter it.
- **When actions are refused after close:** an adjustment or a hand settlement is refused once any job with allocated usage on that load, or on a load downstream of it in the carry chain, is invoiced; an adjustment is also refused once any such job is closed (it would change a closed job's quantities; slice 3 corrections own that). A waste approval and a label note are acknowledgments and stay allowed on a closed job until it is invoiced (the #3188 rule).

### 1.6 Usage version, locks and invalidation

- **Usage version** of a load: a content hash over its held, current revision inputs, leftover and disposition for the current revision, the carried-in figure and source, every active segment (pass id, acres, carrier rate), and the usage version of the load it carried from (so an ancestor change reaches every descendant); never row ids. It is 2.5's own; #3188's acceptance hash is not changed or reused.
- **Lock order for every 2.5 action and close:** every job linked to the load, to any load upstream of it in its carry chain and to any load downstream that took its carry, in job id order; then those loads in load id order. Close keeps its current set and adds downstream loads. Every action re-reads under the locks.
- **Affected jobs** of a load change = every job with an active segment on it or on any load downstream of it in the carry chain. A change to a load's usage version is what slice 3 reads to mark those jobs' drafts stale and flag their posted sets (B12, including field-detail changes with an unchanged total); posted amounts never change by themselves. 2.5 provides `_field_usage_affected_jobs(load)` and stores no draft state itself.
- Races: an action and a pass save may both succeed in either order; the action then shows as out of date. Two office users acting on one state: the second gets `FIELD_REVIEW_STATE_CHANGED` or, for an identical approval, the existing row.

### 1.7 Rate check (flag, never blocks)

Per load, over the **union** of planned and actual products: **planned** = Σ over the jobs on the load of each job's recipe rate × that job's acres from the load, converted to the stock unit with `_field_load_convert_to_stock`; **billed** = used. More than the tolerance above or below planned puts the job on the review list. Planned 0 shows "not in recipe"; a recipe product missing from the tank shows −100%; any contributing job's rate that cannot convert shows "planned unknown" (never 0). Zero-acre jobs skip it. A shared load gives its jobs one percentage.

### 1.8 Waste flag (flag, never blocks)

A load with unaccounted solution above the tolerance (1.4) shows a waste flag on every job with a segment on it, with the gallons and the product they represent. It is billed by default as tank contents (2026-11-24 o). The office may approve it with a reason (clears the flag) and/or lower the billed amount with an adjustment. Unallocated product (1.2) shows the same way and is not billed (Question 1).

### 1.9 Dollars on the review

Only `get_field_job_review`, only office users. Per job and product: (this job's allocated used − this job's planned) × this job's effective unit price, converted to its price unit; effective price = the engine's B6 order when the engine exists (locked deal, then office edit, then snapshot); until then the snapshot, labelled "estimate". A Customer-supplied key is $0; an unpriced product shows "unpriced", never $0. The load's physical percentage is shown separately from each job's dollar estimate. The review labels every figure **live** (not yet drafted), **drafted** or **posted**, so a live change never looks like a billed invoice. Crew readers, the mixer tablet, the phone, the spray record and the usage functions return no money.

### 1.10 Label maximum (note needed to close)

Per active pass and product + source: the pass's filed rate (F4, 2.2 settlement 16; never summed across passes or fields) compared with `max_label_rate` converted into the same unit. Over → close needs a note for (pass, product) whose stored comparison (filed rate, label max, units) still equals the current one; a change to the pass, its loads or the product's label makes it out of date. A label max that cannot be compared shows "label max not comparable" and does not block. No label max: no check.

### 1.11 Shared load settlement (needed to invoice, not to close)

**Settled** (one database predicate, `field_load_is_settled(load)`): a leftover is recorded for the current revision **and** either every job linked to the load is Ready for review (`field_work_done_at` set), closed, ended or invoiced, **or** a hand settlement exists for the current revision. A later pass on a settled load does not unsettle it (S16: it marks the affected drafts stale); a correction (new revision), a new linked job or a cleared Ready marker re-evaluates the predicate live. The slice 3 draft writer must re-check it for every shared load under its job and load locks in the same transaction that creates the draft.

## 2. Quantities that must add up

| Quantity | Must reconcile to | Tolerance | Bad input → outcome |
|---|---|---|---|
| Per load and key: Σ allocated (all jobs) + unallocated | used | exact at 12 places | no active acres → all unallocated (Q1) |
| Per load and key: used | mixed − carried out − to tote, or a current measured figure | exact; never below 0 | leftover above held → capped for product, gauge kept and flagged |
| Per carry: source's carried out = taker's carried in | the same stored figure | exact | two loads race for one carry → one takes it, the other 0 + flag (2.1); carry recorded, not taken → outstanding |
| Per chain: Σ put in over every load in a carry chain | Σ used over those loads + any outstanding carry + to tote | exact | a correction upstream changes every descendant's usage version |
| Per load: held vs sprayed + leftover | 1.4 | 5% unaccounted / 10% over | typo acres high → #3188; typo acres low or leftover missed → waste flag; leftover for an old revision → not recorded, close refused |
| Per job: Σ field usage | Σ its segments' allocations | exact | removed pass → excluded everywhere |
| Planned vs billed per load and product | 1.7 | tolerance, flag | unconvertible recipe → "planned unknown" |
| CRX stock taken | Σ 2.1 ledger rows for the load (draws minus correction credits) = Σ current put in over converted non-Customer keys | exact | conversion missing → no stock row, close refused |
| Measured figure vs raw used | 0 ≤ measured ≤ raw used (Q3) | — | out of date → stops applying, shown |
| Pass start vs load confirmed | start not before confirmation | none (the phone's 5-minute allowance is for future times only) | office-typed paper pass: not checked by the database today; follow-up |

## 3. Worked cases (each is a proof case; expected values come from the rules)

The standard job (`SCENARIOS.md`): fields A 49, B 110, C 69 sprayed (228 acres), planned 51/110/71. Product X recipe 32 fl oz/acre, stock unit gal, carrier 15 finished gal/acre.

**C1 Numeric test (228 acres → 57 planned, 58 mixed, 58 billed).** L1: 58 gal X in 3,480 finished gallons, sprayed A, B, C, ran dry.
- Planned = 32 fl oz × 228 ÷ 128 = **57 gal**. Mixed **58**. Used = billed **58**.
- Allocated: A 12.4649, B 27.9825, C 17.5526 (shown to 4 places; at 12 places they add to exactly 58, B taking the rest; same as S1).
- Rate check +1.75% → no flag. Tank: sprayed 3,420; unaccounted 60 gal = 1.72% → no flag; #3188: no mismatch. Filed rate per pass 32.0 fl oz/acre (58 ÷ (3,480 ÷ 15)).
- Close: one click.

**C2 Shared load with a carry-out.** Job 1 field D, job 2 fields E and F, recipe 32 fl oz/acre (0.25 gal/acre), carrier 15.
- L4: 40 gal X in 2,400 gallons. Sprays D 60 acres (job 1), E 90 acres (job 2). Leftover 150 gallons, `carried`.
- Carried out = 40 × 150 ÷ 2,400 = 2.5 gal. Used 37.5. Job 1 **15 gal**, job 2 **22.5 gal**. Planned 37.5 → 0%. Unaccounted 0.
- L5 (same rig) takes the carry: carried in 150 gallons = **2.5 gal X** (the same stored figure); put in 35 gal X with 2,100 gallons; held 2,250; mixed 37.5. Sprays F 150 acres, ran dry. Used **37.5**, all job 2.
- Job 2 = 22.5 + 37.5 = **60 gal**. Job 1 + job 2 = 75 = 40 + 35 put in: the 2.5 gal is billed once.
- Job 1 is Ready for review and closes while job 2 sprays; L4 is not settled (job 2 not Ready), so job 1's draft is refused. Hand settle of L4: its leftover is already recorded for its current revision, so the settlement only appends (no second leftover write). A later job 2 pass on L4 (20 more acres on E) changes L4's divisor: job 1's share drops to 60 ÷ 170 × 37.5 = 13.2353; L4's usage version changes, job 1's draft goes stale, and L5 (downstream) changes version too. (L4 now has 2,550 gallons sprayed against 2,250 used, so #3188 also flags it for both jobs.)

**C3 Correction with a reason.** As C1, but the tank really had 55: `correct_field_load` (admin, since work is linked) with reason "typed 58, was 55". Revision 2 holds 55; a reversing ledger row returns 3 gal; passes stay linked to revision 1; the legal record files 55 (revision 1's correction chain).
- L1's leftover was recorded for revision 1, so until it is re-recorded for revision 2 the load shows "leftover not recorded" and close refuses `LEFTOVER_REQUIRED` (F4). After "ran dry" is re-recorded: used **55**: A 11.8202, B 26.5351, C 16.6447. Rate check −3.51% → no flag.
- **Measured adjustment instead** (no typo; jug counts say 57.2 went on): adjust with a reason; raw used 58 shown beside 57.2; billed 57.2 (A 12.2930, B 27.5965, C 17.3105); stock unchanged. Same key resent: one row. A new request for 57.0 (expected adjustment = the 57.2 row): appended, billed 57.0. A new request for 57.2 again: appended, billed 57.2. Two users both sending from the 57.2 screen: the second is refused `FIELD_REVIEW_STATE_CHANGED`. A request for 60 (above raw 58): refused (Q3). Never 114.2.

**C4 Unit conversion.** As C1, and L1 also holds product G (dry, mixed in the water), recipe 450 g/acre, stock unit lb.
- Planned = 102,600 g × 0.03527396 ÷ 16 = **226.1942685 lb**. The mixer confirms **104,300 g**; 2.1 stores **229.94212675 lb** and takes it from stock. Used (ran dry) 229.94212675: A 49.4174, B 110.9370, C 69.5877. Rate check +1.66%. X is unchanged from C1.
- A recipe rate in fl oz against a dry stock unit cannot convert: "planned unknown" on the rate check. A confirmed CRX input in fl oz for a dry product: `conversion_missing`, no stock row, close refuses `STOCK_UNIT` until corrected. The same as a Customer-supplied input: returned as entered, $0, close not refused.
- Pricing pounds into the sold unit and cents is the engine's (B3: exact quantity × price, rounded once); #3204's rules stay with the standalone writer (F8).

**C5 Waste.** As C1, but only 200 acres are logged (A 49, B 110, C 41), gauge "ran dry": sprayed 3,000; unaccounted 480 gal = **13.8%** → waste flag; the job still closes. Billed 58 gal over 200 acres (A 14.2100, B 31.9000, C 11.8900); rate check: planned 50, +16%; dollar estimate at 41.37/gal = **$330.96** over plan. The office may fix the acres or leftover, approve the waste with a reason, or lower the billed amount (≥ 50, ≤ 58) with a reason.

**C6 Load with no acres.** A second load L2 on the job ran dry with 10 gal X, but every pass was linked to L1: unallocated **10 gal** on L2's load row, waste flag (unaccounted 100%), not billed (Q1); job totals and field rows unchanged. With 80 of L2's 100 gallons to tote and no passes: to tote 8 gal, unallocated 2 gal, unaccounted 20%.

**C7 Label maximum.** X label max 30 fl oz/acre; C1's passes file 32.0 fl oz/acre → close refuses `FIELD_JOB_CLOSE_LABEL_NOTE` until a note is saved for each pass and X. Changing one pass's acres changes its filed rate → its note is out of date, close refuses again. Two 50-acre passes on one field each at 20 fl oz/acre against a 30 max → no note needed (never summed).

**C8 Legacy job (section 4).** The same 228 acres on an `at_completion` job: under #3242's formula 58 × 228 ÷ 232 = **57 gal**; `field_job_usage` returns no rows.

**C9 Exact sums.** 1 gal in a load sprayed by three passes of 10 acres each: allocations 0.333333333334 (the earliest pass takes the rest), 0.333333333333, 0.333333333333; sum exactly 1. S17's carry: 58 × 200 ÷ 3,480 = 3.333333333333 carried out, used 54.666666666667; the taker's carried in is 3.333333333333.

## 4. Which quantity governs which job (#3242 vs the field engine)

| | `at_completion` jobs (every live job today) | `batch` jobs (switch on; staging only today) |
|---|---|---|
| Quantity rule | #3242 (KI-185), if it merges: planned quantity × sprayed acres ÷ planned acres | This contract: tank contents spread by logged acres |
| Stock | at completion, the same scaled quantity | once at load confirmation (2.1); never at completion |
| CRX invoice | the legacy transfer where it is still used (tests, staging); in production these jobs are finished and billed in Chem Man once `field_billing_start_date` is set (B14) | slice 3 engine only; the legacy transfer refuses batch jobs (2.2 settlement 18) |

- A job's `stock_path` is set at creation and never changes (2.1 D1), so no job is governed by both.
- Every 2.5 function and table refuses or ignores non-batch jobs. 2.5 reads no `application_record_fields`, `_job_sprayed_*` or #3242 helper, and re-emits, grants or triggers nothing on the functions #3242 changes (`_complete_job_replay_impl_20261015`, `_transfer_job_to_invoice_intent_impl_20260908`, `_sync_quote_job_reservations`) or on `application_records`.
- **This does not release #3242's hold.** It still waits for Taha's GitHub Approve (Mason, 2026-12-06).

## 5. Close decision table (`close_field_job` after 2.5)

The 2.2 and #3188 refusals stay as they are and run first; 2.5 adds the rows marked **new**. "Invoice" says only whether **2.5's** checks stop a draft; the slice 3 engine still applies B1, B14 (switch-on date, Chem Man mark) and the unsprayed-end rule, and an all-$0 payer set makes no invoice (B7).

| Situation | Close | Invoice (2.5's part) | Office way out |
|---|---|---|---|
| Missing field, reported acres left, positive pass with no field or segment, unreviewed duplicate, leftover not recorded for the current revision, zero active acres | Blocks (2.2) | — | fix the pass, close acres, record leftover, unsprayed end |
| Carrier rate missing, unconverted CRX input or carried input, mid-tank add, unmeasured dose, history too long, filed blend ticket | Blocks (2.2) | — | as the message says |
| Tank over-sprayed > 10% (or unrated), not accepted | Blocks `LEFTOVER_TOO_LARGE` (#3188) | — | fix numbers or Accept |
| **new** A pass over the label maximum with no current note | **Blocks `FIELD_JOB_CLOSE_LABEL_NOTE`** | — | write the note |
| **new** Unaccounted solution > tolerance (waste) | Flag | — | optional: approve, adjust, or fix numbers |
| **new** Unallocated product on a load | Flag | not billed (Q1) | optional: link the work |
| **new** Rate check above tolerance | Flag | — | optional: adjust (lower) with a reason |
| **new** Measured adjustment out of date | Flag | raw used bills | optional: re-enter |
| **new** Shared load not settled | Closes | Draft refused (B1) | wait, or settle by hand |
| **new** Label max not comparable; planned unknown | Flag | — | — |
| Mix differs, stock short, extra field, extra acres, kept second pass | Flag (2.1/2.2) | — | optional |
| Substitute with no price | Flag | drafts; posting held (M9) | price it |
| Clean job | **Closes in one click** | not stopped by 2.5 | — |

Only one new blocker (label note), which `SPEC.md` stage 8 already lists as needed to close (G6).

## 6. State, permissions and rollout

- Rules that always hold: usage is derived, never stored; every stored 2.5 row is append-only with who, when and reason; no 2.5 action moves stock or writes a load revision (the hand-settle leftover goes through 2.1's own writer); the usage figures are the same in the review, the close, the engine and the reports.
- Permissions: the new tables have RLS on, an office-only `SELECT` policy, and `INSERT`/`UPDATE`/`DELETE` revoked from `anon` and `authenticated` (and column privileges likewise). Every 2.5 function: `EXECUTE` revoked from `PUBLIC` and `anon`, granted to `authenticated`, and checks inside: an active admin, or an active sales rep without `jobs` in `denied_pages` (`_field_work_is_office`), then the actor's right for that action (Q2), then that every id sent belongs together (load on the job, pass on the job, key on the load). The engine calls the readers inside its own transaction as the signed-in office user, so the same check passes; no crew grant is added. Internal helpers (`_field_usage_affected_jobs`, the 12-place allocator) are revoked from every API role.
- Existing rows: no backfill. Read-only check at apply: `SELECT count(*) FROM jobs WHERE stock_path = 'batch'` (0 live today).
- Rollout: database first, compatible with the deployed app (signatures unchanged; the new close refusal reaches batch jobs only, which exist on staging only). Until the office close screen exists, a staging batch job over the label max is closed by calling `save_field_label_max_note` then `close_field_job` as an office user (the 2.2 thin-run pattern). `field_batch_stock_enabled` stays off in production until 2.5, the slice 3 engine and corrections are live; #3188 ships with or after #3286.
- Out of scope, owned elsewhere: the "sprayed, not billed" list and its counts (SPEC stage 8 office views) belong to the office screens lane with the slice 3 switch-on date; draft stale marks and posted-set flags are the slice 3 engine's (it reads 1.6).

## 7. Proof cases (disposable database migrated to the staging schema, real roles, through the real entry points; never production)

1. C1 exactly, including the three tank measures, the filed rate and a one-call close.
2. C2: 15 / 22.5 / 37.5 / 60 and 75 = 40 + 35; job 1 draft refused while L4 is unsettled; hand settle with the leftover already recorded appends only; hand settle with a different leftover refused; the extra 20 acres move job 1 to 13.2353 and change L4's and L5's usage versions; `_field_usage_affected_jobs(L4)` = jobs 1 and 2.
3. A two-hop carry chain (L1 → L2 → L3) with a correction on L1 after L3 took L2's carry: every load's usage and the chain total reconcile exactly; L2 and L3 versions change; a carry recorded but not yet taken shows as outstanding.
4. An impossible carry: 10 gal X in 100 gallons, 150 recorded `carried`: L1 carried out 10 (capped), the taker gets 10, never 15; gauge kept and flagged.
5. `to_tote` 80 of 100 gallons: 8 gal of 10 removed, used 2.
6. C3 correction including the leftover re-record; the measured sequence (resend, 57.0, 57.2 again, concurrent edit, above raw refused, clear); an adjustment out of date after a correction applies raw used.
7. C4 including the unconverted CRX input (close refused) and an unconverted Customer-supplied input (close allowed, $0, no stock row); CRX stock rows = current put in over converted non-Customer keys, including the C3 correction credit.
8. C5, C6 and C9 exactly; tolerance at exactly 5% no flag, just above flagged; the tolerance setter refuses 0, 26 and a non-number, and a non-admin.
9. C7 per pass, out of date after an acres change, and the two-partial-passes case.
10. Rate check with a substitute (X planned, only Y in the tank: X −100%, Y "not in recipe") and one job's unconvertible rate ("planned unknown").
11. Mixed sources: the same product as CRX stock and Customer-supplied on one load and from two warehouses: separate keys, the Customer key $0 in the dollar estimate.
12. Roles: admin and sales rep (per Q2); sales rep with `jobs` denied, inactive rep, applicator, inactive applicator, mix-site account, driver, entity_recipient, anon refused on every 2.5 function; direct table writes refused for admin and rep; ids from another job refused; no crew reader returns money.
13. `at_completion` job: every 2.5 reader returns nothing and every action refuses; no 2.5 object references the #3242 functions or `application_records` (catalog check of dependencies, grants and triggers).
14. Races through the real entry points: adjustment vs `correct_field_load`, settle vs pass save, approval vs pass save, close vs adjustment, close on job 1 vs a pass on job 2 sharing a load and a carry; no deadlock; each ends whole; an approval that commits before a pass save shows as out of date afterwards.
15. Close after an adjustment on a load whose other job closed: refused; waste approval and label note on a closed, uninvoiced job: allowed.

## Questions for Mason (money rules; the build waits for answers)

1. **A tank that has product in it but no acres logged against it (all the spraying was linked to another tank): does that product bill to the customer?**
   Recommended: **No.** It shows on the review as unbilled product with a waste flag; if the work was linked to the wrong tank, the office fixes the link and it then bills normally. Billing it automatically would mean guessing which fields and payers it went on. (A rained-out tank already bills nothing, M4.)
2. **Who may lower a tank's billed amount and settle a shared tank by hand?** (Approving waste and writing label notes stay with any office user, as already decided.)
   Recommended: **an admin, or the sales rep who created every job on that tank.** Both change what customers pay, and on a shared tank what other reps' customers pay. This matches the 2026-12-06 rule for changing a job's application service.
3. **May the office raise a tank's billed amount above what the tank numbers show (for example a jug count says more went in than was typed)?**
   Recommended: **No.** Only lower, with a reason. If more really went in, the office corrects the load, which also takes the extra stock, so the bill and the stock never disagree.

## Follow-ups (not 2.5)

- 2.2's `MEASURED_DOSE_REQUIRED` refuses a pass on a tank with finished + carried-in gallons of 0, so S35's dry load with no water cannot close today; how a dry dose is filed needs a decision before S35 is re-proved (database lane). 2.5's usage handles such a load by acres.
- Office-typed paper passes dated before the load was confirmed are not checked by the database (the phone refuses them, #3265).
- Docs drift (with `NEXT-STEPS-2026-12-07.md` › Other): `CONTRACT-batch-stock.md` §2 carried-mix divisor ("÷ finished gallons" → "÷ finished + carried-in gallons"); `SPEC.md` stage 8 "Leftover recorded" row (1.4).
- `_field_load_carried_mix` is uncapped and used by the 2.2 legal record; 2.5's usage caps the carried figure (1.2), and the legal record should read the same capped figure (database lane, with the 2.5 build).
