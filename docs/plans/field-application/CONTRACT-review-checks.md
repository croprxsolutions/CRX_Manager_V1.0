# Behavior contract: review checks and `field_job_usage` (slice 2.5)

**Status: draft v3, paused for Mason's answers (Questions 1–4) after three Astra rounds (see Review status) (2026-12-07, lane C of `NEXT-STEPS-2026-12-07.md`). Docs only; nothing here authorizes building.** The money questions for Mason are at the end; the build waits for his answers. Design: `SPEC.md` stage 8 and section 8.1. Billing rules that consume this: `CONTRACT-field-billing.md` B1, B2, B3, B6, B12, B14. Loads: `CONTRACT-batch-stock.md`. Work entries and the close function: `docs/plans/2026-11-29-field-work-entries-CONTRACT.md` (2.2). Numbers: `SCENARIOS.md` S1, S5, S14–S17, S20, S24, S35. Made-up numbers only.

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
- F11 `correct_field_load` refuses (`FIELD_LOAD_JOB_NOT_OPEN_BATCH`) once any job **linked to that load** is closed or invoiced (`20270413210000`); a job linked only to a load **downstream** of it in a carry chain does not stop it.
- F12 Close captures a price snapshot for a product that reaches the job only through a carried mix (2.2 `close_field_job`, "Luna r19 MED" block, `20270417120000` ~L2262).

## 1. Outcome and authority

**Outcome.** Read-only functions say how much of each product each batch job used, per load, field, spray date and pass, from what went in the tank; the office review shows planned vs mixed vs billed with the checks below; `close_field_job` gains the 2.5 checks; the slice 3 engine prices only from these functions and never recomputes them (B2). Service acres are not part of usage: the engine counts them once per pass from the work entries (B2, M8).

### 1.1 The usage key

A **usage key** is (load, product, Customer-supplied yes/no, source vendor id, stock location, unit), compared null-safe (an ordinary CRX line has no vendor). The unit is the stock unit, or the entered unit for an unconverted Customer-supplied input (1.2). Current-revision inputs and the carried-in mix are both aggregated to this key before anything is joined (rate, rate unit and display names are not part of it).

### 1.2 How usage is worked out (per load and key)

Stored amounts are used as stored, never rounded. **Every derived quantity is an exact fraction** (Question 4, answered): a pair (numerator, denominator) of exact `numeric` values, never divided out; multiplying and adding fractions stays exact, and the only rounding anywhere is the engine's one rounding to the cent per job and product (B3): cents = round half up (numerator × unit price in cents ÷ denominator). Readers return the pair plus a display decimal that nothing computes from. Where a share is the whole (a carry of the whole tank), the amount is copied, not divided.

| Quantity | Rule |
|---|---|
| **Held** | finished + carried-in gallons |
| **Put in** | the load's current revision inputs (F3) |
| **Carried in** | the transferred product of the carry this load took (below) |
| **Mixed** | put in + carried in |
| **Carried out** | **Claimed carry wins:** if another load took this load's carry, the gallons are that load's `carried_in_gallons`, whatever this load's later revisions or gauge say. If not yet taken: a `carried` leftover recorded for the current revision (shown as **outstanding carry**). Transferred product = mixed when gallons ≥ held; else mixed × gallons ÷ held (a fraction). One helper works it out; the taking load's carried-in calls the same helper with the same inputs, so both sides hold the same number |
| **To tote** | a `to_tote` leftover recorded for the current revision; same formula. Never alongside a claimed carry (one disposition per load) |
| **Raw used** | mixed − carried out − to tote (never below 0; `ran_dry` and `none` subtract nothing) |
| **Used** | the effective measured adjustment (1.5) if any, else raw used |
| **Job share** | per (job, load, key): used × this job's active segment acres on the load ÷ the load's active segment acres, as a fraction. This is the figure the engine prices (B3) |
| **Segment allocation** | used × segment acres ÷ the load's active segment acres, as a fraction, so a job's segments add to its share exactly with no remainder rule. Used for field and spray-date lines only |
| **Unallocated** | used > 0 with no active segment acres: all of used, once, on the load |

- **Held = 0** (a dry load with no water): no carry, tote or gallon check; carried out and to tote are 0 (no division); job shares by acres as usual.
- A gauge above held is capped for product only: the gauge stays as entered with its existing flag.
- **Leftover not current:** an untaken leftover recorded for an older revision subtracts nothing and the load shows "leftover not recorded"; close already refuses it (F4). A claimed carry is never "not current".
- **Unconverted inputs:** an unconverted CRX input returns its entered amount and unit with `conversion_missing` and is left out of every stock-unit total; close refuses (`STOCK_UNIT`). An unconverted Customer-supplied input (close does not refuse it, F4) is a key in its entered unit: shared and allocated like any key, billed $0, no stock, shown as entered on the legal record and reports.
- Customer-supplied keys bill $0 (engine). Other vendor keys are ordinary CRX sales (2026-11-29).
- Usage reads each load's current revision; the legal record reads the sprayed revision's correction chain (2.2 settlement 16). They answer different questions (C3).
- **Carry composition is shared with the legal record:** 2.5 re-emits `_field_load_carried_mix` to use the same capped transfer, so the filed dose and the bill agree on what a carry held (proof 4).

### 1.3 What the readers return

- `field_job_usage(p_job_id)`: one row per (this job's active segment, usage key): segment id, pass id, load id, field id, spray date, the key, **segment allocation** (fraction), markers (`conversion_missing`, `leftover_not_recorded`, `outstanding_carry`, `adjustment_out_of_date`). Segment acres come once per segment from `field_job_segments(p_job_id)` (segment id, pass, load, field, spray date, acres), never summed across keys. Service acres are the engine's, once per pass (B2).
- `field_job_load_usage(p_job_id)`: one row per (load the job sprayed or is linked to, usage key): held, put in, carried in, mixed, carried out, to tote, raw used, used, the effective adjustment and any adjustment that no longer matches a key, load active acres, **this job's share**, unallocated (the load's figure, the same on every linked job's reader, never added into a job), and the load's two versions (1.6).
- `field_job_usage_version(p_job_id)`: a hash of every row of the two readers above for that job. The engine stores it on a draft; a different value later means the draft is stale (1.6).
- `field_job_usage_final(p_job_id)`: true when every load the job's usage depends on (its own loads and every upstream load in their carry chains) has a leftover recorded for its current revision or its carry claimed. Close already needs it for the job's own loads; the engine must also check it (1.11).
- No money in any of these. Batch jobs only: an `at_completion` job returns no rows (section 4).
- `get_field_job_review(p_job_id)`: the office review (1.7–1.9), the only reader with dollars.

### 1.4 Tank gallons (which tolerance rule owns what)

For a load: **held**; **sprayed** = Σ active segment acres × that pass's carrier rate, every job; **leftover** for the 2.5 measure = the leftover recorded for the current revision (0 for `ran_dry`/`none`).

| Rule | Measure | Outcome | Owner |
|---|---|---|---|
| Phone save | (sprayed + left) vs held, jobs on that applicator's phone | > 5% over: refused on the phone; a **finished** tank > 5% short: the applicator ticks | #3265 (screen) |
| Over-sprayed | #3188's own formula and scope (its stored leftover, upstream tanks, used ≤ 0, unrated passes) | close refused until accepted | #3188 (unchanged by 2.5) |
| **Unaccounted solution (waste)** | (held − sprayed − leftover) ÷ held | ≤ tolerance (default 5%): nothing. **Above: waste flag** (1.8). **Unknown** while the leftover is not recorded for the current revision or any active pass on the load has no carrier rate | **2.5** |

Held = 0 skips only the 2.5 measure; #3188 behaves as it does today. `SPEC.md` stage 8's "Leftover recorded" row describes one two-sided 5% gap; the over side has since been decided as #3188's 10% (Mason 2026-12-06, newer), so the 5% now applies to the unaccounted side only. The SPEC row is fixed by the docs-drift follow-up (`NEXT-STEPS-2026-12-07.md` › Other; this lane was told not to edit `SPEC.md`).

### 1.5 Office actions added by 2.5

All `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `p_idempotency_key text` required. Order inside each, as 2.2: actor and current access → keyed replay (same key, actor, operation and payload returns the saved result, also after close; a different payload is refused) → locks (1.6) → replay checked again → the screen's expected state (`FIELD_REVIEW_STATE_CHANGED` when it differs) → rules → write. Reasons and notes must be non-blank after trimming; numbers finite; ids must belong together (load on the job, pass on the job, key on the load). A refused request writes nothing.

| RPC | Does | Who | Stored (append-only; who, when, reason) |
|---|---|---|---|
| `adjust_field_load_usage(p_load_id, p_key jsonb, p_measured_quantity, p_expected_adjustment_event_id, p_expected_physical_version, p_reason, key)` | Sets one key's **used** to a measured figure (B03). The key must exist on the load's current contents. 0 ≤ measured ≤ raw used (Q3); NULL clears it. Never moves stock (a wrong confirm uses `correct_field_load`, which also fixes stock). Each new request appends an event, even with the same value. | any office user, any job (Q2) | `field_load_usage_adjustments` events: load, key, measured or clear, raw used and physical version at the time, the event it follows; ordered by (`created_at` = `clock_timestamp()` under the lock, id) |
| `approve_field_load_waste(p_job_id, p_load_id, p_expected_physical_version, p_reason, key)` | Optional. Clears the waste flag for that state (D11). Refused while the waste is unknown. Billing is unchanged (waste bills by default, 2026-11-24 o). | any office role (D11) | `field_load_waste_approvals`: unique per (job, load, physical version); unaccounted gallons |
| `save_field_label_max_note(p_job_id, p_record_id, p_product_id, p_expected_comparison jsonb, p_note, key)` | Records what happened when a pass went over the label maximum (G6). The legal record keeps the actual rate. | any office role | `field_label_max_notes`: unique per (pass, product, comparison); the comparison (1.10) |
| `settle_field_load(p_load_id, p_expected_revision_id, p_expected_physical_version, p_leftover_gallons NULL, p_disposition NULL, p_reason, key)` | Settles a shared load by hand (Sol 6). Leftover already recorded for the current revision: the sent leftover must be null or the same, and only the settlement is appended. None recorded: the leftover is required and is written by 2.1's internal leftover logic in the same transaction (not a second keyed call). A different reading is refused (`FIELD_LOAD_SETTLE_LEFTOVER_DIFFERS`): use the correction path. | any office user, any job (Q2) | `field_load_settlements`: load, revision, the linked job set, leftover, physical version **after** the write |
| `resolve_field_load_unallocated(p_load_id, p_expected_physical_version, p_expected_unallocated jsonb, p_reason, key)` | Writes off a load's unallocated product as waste, not billed (1.12). Refused when nothing is unallocated or when the sent per-key quantities differ from the current ones (`FIELD_REVIEW_STATE_CHANGED`). Moves no stock. | any office user, any job (Q2) | `field_load_unallocated_resolutions`: load, physical version, per-key unallocated quantities, linked job set; unique per (load, physical version, quantities) |
| `set_field_review_tolerance(p_name, p_expected_pct, p_pct, p_reason, key)` | Sets `field_unaccounted_tolerance_pct` or `field_rate_check_tolerance_pct` (default 5), 0 < pct ≤ 25. Locks the setting row; refuses if the current value differs from `p_expected_pct`. | admin | the setting row (its only writer) plus an audit row (old, new, reason) |

- **Effective adjustment:** take the latest event for (load, key), clears included; it applies only if it is a measured value and its recorded physical version equals the load's current one. Otherwise raw used applies and the review shows "measured adjustment out of date" (or "no longer matches the tank" when the key is gone) with both figures. No close blocker.
- **Refused after invoicing, not after close:** an adjustment or a hand settlement is refused once any job whose quantities it can change (the jobs with segments on that load, plus, for a settlement, every job linked to it) is invoiced. Before that, closed jobs may change: their drafts go stale (1.6). A waste approval and a label note are acknowledgments and stay allowed until the job is invoiced (the #3188 rule).

### 1.6 Versions, locks and invalidation

- **Physical version** of a load: a content hash of what is physically true of the tank: held, current revision inputs, the current-revision leftover and disposition, the claimed carry-in gallons and its source's physical version (so an upstream change to contents reaches downstream tanks, but an upstream segment edit does not). Measurements, waste approvals and settlements bind to it. Never row ids; 2.5's own; #3188's hash is untouched.
- **Usage version** of a job (`field_job_usage_version`): changes whenever any row of its usage readers changes: a field or spray-date move, acres, an effective adjustment, a removed segment, a downstream share. The slice 3 engine stores it on each draft and marks the draft stale, and flags a posted set, when it differs (B12, including a field-detail change with the same total); posted amounts never change by themselves; a stale draft refreshes before posting.
- **Lock order** for every 2.5 action and close: find the jobs linked to the target loads and to every load upstream and downstream in their carry chains; lock those jobs in id order, then those loads in id order; then find the set again: if it grew, refuse `FIELD_REVIEW_STATE_CHANGED` (the screen retries). Close keeps its current lock set and adds downstream loads the same way.
- **Races:** an action and a pass save may both succeed in either order; the action then shows as out of date. Two users acting on one state: the second gets `FIELD_REVIEW_STATE_CHANGED`, or the existing row for an identical acknowledgment.

### 1.7 Rate check (flag, never blocks)

Per load, over the **union** of planned and actual products: **planned** = Σ over the jobs on the load of each job's recipe rate × that job's acres from the load, converted to the stock unit with `_field_load_convert_to_stock`; **billed** = used. Above the tolerance in either direction puts the job on the review list. Planned 0 shows "not in recipe"; a recipe product missing from the tank shows −100%; any contributing job's rate that cannot convert shows "planned unknown". Zero-acre jobs skip it. A shared load gives its jobs one percentage.

### 1.8 Waste flag (flag, never blocks)

A load whose unaccounted solution is above the tolerance (1.4) shows a waste flag, with the gallons and the product they represent, on every job **linked** to it. It bills by default as tank contents (2026-11-24 o). The office may approve it with a reason (clears the flag), lower the billed amount, or fix the numbers. While unknown (1.4) it shows "waste unknown until the gauge is recorded" and cannot be approved. Unallocated product (1.2) is not billed and is never silently dropped (Question 1, answered): see 1.12.

### 1.12 Unallocated product must be resolved (Mason, 2026-12-07: "make sure we account for it")

A load with unallocated product (1.2) on any key is **unresolved** until one of these holds for its current physical version (1.6):
- **The work is linked:** a pass is linked to the load, so the product has acres and bills normally (the unallocated figure becomes 0).
- **The tank figures are corrected:** the leftover is re-recorded as `carried` (the next load claims it and bills it) or `to_tote`, or the load is corrected through 2.1, so the unallocated figure becomes 0.
- **It is written off:** `resolve_field_load_unallocated` (1.5) records it as waste, not billed, with the actor, a reason, and the exact unallocated quantity per key at that physical version.

While unresolved: every **open** linked job's close is refused (`FIELD_JOB_CLOSE_UNALLOCATED`, section 5), and the load stays on the office review list ("tank product with no acres") whatever the state of its jobs, until resolved. A write-off lapses if the load's physical version or its unallocated figures change (the load is unresolved again; shown, and any open linked job is refused again). Stock is unaffected: the product already left stock at load confirmation (2.1), so a write-off moves no stock and only labels where it went. A shared load is resolved once for all its jobs and counted once in reports.

### 1.9 Dollars on the review

Only `get_field_job_review`, only office users. Per job and product, **estimated charge** = this job's billable quantity × its effective unit price in the price unit, rounded once to the cent; billable = CRX-sale keys only (Customer-supplied keys are $0, planned and actual). The **difference** shown = estimated charge of actual − estimated charge of planned (two once-rounded figures subtracted). Effective price follows B6 when the engine exists (locked deal, office price edit, snapshot); until then the snapshot (including F12's carry-only capture), labelled "estimate". Unpriced shows "unpriced", never $0. The load's physical percentage is shown separately. Every figure is labelled **live**; when slice 3 drafts and posts exist, the review shows their stored figures and revision beside the live ones, never relabelled. Crew readers, the tablet, the phone, the spray record and the usage readers return no money.

### 1.10 Label maximum (note needed to close)

Per active pass and product (all sources of that product added together, since the label limits the product): for each segment, the load's actual rate = the product's amount in the tank sprayed (the segment's effective revision plus carried-in, as filed) ÷ (held ÷ the pass's carrier rate). The highest segment rate is compared with `max_label_rate` converted into the same unit (never summed across passes). Over → close needs a note whose **comparison** still matches: (pass, field, product, highest segment rate, label max, label unit). Close reads the product rows `FOR SHARE` and uses the same comparison for the check and the filed record. A label max that cannot be compared shows "label max not comparable" and does not block. No label max: no check. The 2.2 filed per-pass average is unchanged.

### 1.11 Shared load settlement (needed to invoice, not to close)

`field_load_is_settled(load)`: the leftover is recorded for the current revision (or the carry is claimed) **and** either every job linked to the load is Ready for review, closed, ended or invoiced, **or** a hand settlement exists for the current revision **and** the same linked job set. A later pass on a settled load does not unsettle it (S16; the affected drafts go stale). A new revision or a newly linked job makes a hand settlement lapse; a cleared Ready marker re-evaluates the first branch live. The slice 3 draft writer must check `field_load_is_settled` for every load the job shares and `field_job_usage_final(job)` under its job and load locks in the same transaction that creates the draft.

## 2. Quantities that must add up

| Quantity | Must reconcile to | Tolerance | Bad input → outcome |
|---|---|---|---|
| **Physical**, per carry chain and key | Σ put in = Σ raw used + outstanding carry + to tote | exact (fractions) | a correction upstream changes downstream physical versions |
| Per carry: source carried out = taker's carried in | the same helper and inputs | exact | two loads race for one carry: one takes it, the other 0 + flag (2.1) |
| **Billed**, per load and key | Σ job shares + unallocated = used; used = raw used − reasoned reduction | exact (fractions) | C3: reduction 0.8 gal |
| Per job, load and key: Σ segment allocations | the job share | exact | removed pass excluded everywhere |
| Per load: held vs sprayed + leftover | 1.4 | tolerance / #3188 | typo acres high → #3188; acres low or leftover missed → waste flag; leftover for an old revision → unknown, close refused |
| Planned vs billed per load and product | 1.7 | tolerance, flag | unconvertible recipe → "planned unknown" |
| CRX stock, per (load, product, stock location, unit) | Σ signed 2.1 ledger rows (draws − correction credits) = current put in of the converted non-Customer keys | exact | conversion missing → no stock row, close refused; warehouse change → each location reconciles |
| Measured figure | 0 ≤ measured ≤ raw used (Q3) | — | out of date → raw used applies, shown |
| Pass start vs load confirmed | start not before confirmation | none in the database today | office paper pass: follow-up (the phone refuses it, F6) |

## 3. Worked cases (each is a proof case; expected values come from the rules)

The standard job (`SCENARIOS.md`): fields A 49, B 110, C 69 sprayed (228 acres), planned 51/110/71. Product X recipe 32 fl oz/acre, stock unit gal, carrier 15 finished gal/acre.

**C1 Numeric test (228 acres → 57 planned, 58 mixed, 58 billed).** L1: 58 gal X in 3,480 finished gallons, sprayed A, B, C (one pass each), ran dry.
- Planned = 32 fl oz × 228 ÷ 128 = **57 gal**. Mixed **58**. Used = job share = billed **58** (one job on the load: no division).
- Segment allocations: A 12.4649, B 27.9825, C 17.5526 (shown to 4 places; exactly 58 × 49/228, 58 × 110/228, 58 × 69/228, adding to exactly 58; same as S1).
- Rate check +1.75% → no flag. Tank: sprayed 3,420; unaccounted 60 gal = 1.72% → no flag; #3188: no mismatch. Filed rate per pass 32.0 fl oz/acre (58 ÷ (3,480 ÷ 15)).
- Close: one click.

**C2 Shared load with a carry-out.** Job 1 field D, job 2 fields E and F, recipe 32 fl oz/acre (0.25 gal/acre), carrier 15.
- L4: 40 gal X in 2,400 gallons. Sprays D 60 acres (job 1), E 90 acres (job 2). Leftover 150 gallons, `carried`.
- Carried out = 40 × 150 ÷ 2,400 = 2.5 gal. Used 37.5. Job 1 **15 gal**, job 2 **22.5 gal**. Planned 37.5 → 0%. Unaccounted 0.
- L5 (same rig) takes the carry: carried in **2.5 gal X** (same helper, same inputs); put in 35 gal X with 2,100 gallons; held 2,250; mixed 37.5. Sprays F 150 acres, ran dry. Used **37.5**, all job 2.
- Job 2 = 22.5 + 37.5 = **60 gal**. Job 1 + job 2 = 75 = 40 + 35 put in: the 2.5 gal is billed once.
- Job 1 is Ready for review and closes while job 2 sprays; L4 is not settled (job 2 not Ready), so a draft for job 1 is refused. The office hand-settles L4 (its leftover is already recorded for the current revision, so only the settlement is appended); the job 1 draft is then made, storing job 1's usage version.
- The office then types a paper pass on job 2's field E for 20 more acres from L4 (the phone would refuse it: 2,700 against 2,400 held). L4 now has 170 acres: job 1's share = 37.5 × 60 ÷ 170 = **225/17 gal** (13.2353…), job 2's L4 share 825/34 (job 2 total 2,100/34 = 1,050/17); 225/17 + 825/34 = 37.5 exactly. Job 1's usage version changes, so its draft is stale; L4's physical version does not change (the settlement still stands; S16). #3188 also flags L4 (2,550 sprayed vs 2,250 used).

**C3 Correction with a reason.** As C1, but the tank really had 55: `correct_field_load` (admin, since work is linked; the job is still open, F11) with reason "typed 58, was 55". Revision 2 holds 55; a reversing ledger row returns 3 gal.
- L1's "ran dry" was recorded for revision 1, so the load shows "leftover not recorded" and close refuses `LEFTOVER_REQUIRED` until it is re-recorded for revision 2.
- Then: billed **55** (A 11.8202, B 26.5351, C 16.6447); rate check −3.51% → no flag.
- Legal record, asserted separately: passes stay linked to revision 1; the filed rate is 55 ÷ (3,480 ÷ 15) = 0.237069 gal = **30.3448 fl oz/acre**, filed product **54.0517 gal** over 228 acres (the tank was sized for 232 acres). Billing (55, what went in) and the legal record (54.0517, what the rate puts on 228 acres) are both right and differ by design.
- **Measured adjustment instead** (no typo; jug counts say 57.2 went on): adjust with a reason; raw used 58 beside 57.2; billed 57.2 (A 12.2930, B 27.5965, C 17.3105); stock unchanged; reasoned reduction 0.8. Same key resent: one event. A new request for 57.0: billed 57.0. A new request for 57.2: billed 57.2 (a replacement, never added). Two users sending from the same screen: the second refused. 60 (above raw 58): refused (Q3). Blank reason: refused, nothing written. Clear, then the load returns to an earlier state: stays cleared (latest event wins).

**C4 Unit conversion.** As C1, and L1 also holds product G (dry, mixed in the water), recipe 450 g/acre, stock unit lb.
- Planned = 102,600 g × 0.03527396 ÷ 16 = **226.1942685 lb**. The mixer confirms **104,300 g**; 2.1 stores **229.94212675 lb** and takes it from stock. Billed 229.94212675: A 49.4174, B 110.9370, C 69.5877. Rate check +1.66%. X unchanged from C1.
- A recipe rate in fl oz against a dry stock unit: "planned unknown". A confirmed CRX input in fl oz for a dry product: `conversion_missing`, no stock row, close refuses `STOCK_UNIT`. The same as a Customer-supplied input: its own key in fl oz, shared by acres, $0, no stock row, close not refused.
- Pricing pounds into the sold unit and cents is the engine's (B3); #3204's rules stay with the standalone writer (F8).

**C5 Waste.** As C1, but only 200 acres are logged (A 49, B 110, C 41), gauge "ran dry": sprayed 3,000; unaccounted 480 gal = **13.8%** (8 gal of X) → waste flag; the job still closes. Billed 58 over 200 acres (A 14.21, B 31.90, C 11.89); planned 50, +16%; estimated difference at 41.37/gal = **$330.96**. The office may fix the acres or leftover, approve the waste with a reason, or lower the billed amount anywhere from 0 to 58 with a reason. Before the gauge is recorded: "waste unknown", no approval possible.

**C6 Load with no acres.** A second load L2 linked to the job ran dry with 10 gal X, but every pass was linked to L1: **10 gal unallocated** on L2, not billed (Q1); job totals and field rows unchanged. Close refuses `FIELD_JOB_CLOSE_UNALLOCATED` and L2 is on the office review list. Three ways out, each proven: relink one pass to L2 (the 10 gal bills by acres; close allowed); re-record L2's leftover as `carried` (the next load claims and bills it); or write it off with a reason (close allowed, 10 gal recorded as waste, nothing billed, stock unchanged). A write-off then lapses if L2 is corrected to 12 gal (unresolved again). With 80 of L2's 100 gallons to tote instead: to tote 8 gal, unallocated 2 gal, unaccounted 20%. If L2 is shared by two jobs, both show the same 10 gal once, one write-off resolves it for both, and reports count it once.

**C7 Label maximum.** X label max 30 fl oz/acre; C1's segments are at 32.0 fl oz/acre → close refuses `FIELD_JOB_CLOSE_LABEL_NOTE` until a note is saved for each pass and X. Changing a pass's acres leaves its rate at 32.0, so its note still counts. A correction of L1 to 54 gal (29.8 fl oz/acre, under the max) removes the need; back to 58 restores the old comparison and its note counts again. A pass whose two segments come from tanks at 40 and 20 fl oz/acre (filed average 30) needs a note (highest segment 40). The same pass with 20 fl oz/acre of X from CRX and 20 from Customer stock in one tank is 40 → note. Two separate passes at 20 each: no note. A label edit racing a close: close sees one comparison for both the check and the filed record.

**C8 Legacy job (section 4).** The same 228 acres on an `at_completion` job: under #3242's formula 58 × 228 ÷ 232 = **57 gal**; the 2.5 readers return no rows.

**C9 Exact sums and the half-cent.** 1 gal in a load sprayed by one job in three 10-acre passes: job share 1 exactly; segment allocations 1/3 each; sum exactly 1. A job whose share is 1/6 gal (one job's 10 of 60 acres on a 1-gal load) at a price of 3 cents per gallon: 1 × 3 ÷ 6 = exactly half a cent, rounded once to **1 cent** (integration proof with the slice 3 engine, which rounds from the job share's fraction, not from segment allocations or a display decimal). The same at 33 cents and a share of 1/3 gal: exactly 11 cents. S17's carry: 58 × 200 ÷ 3,480 = 10/3 gal carried out and in, the same fraction both sides; used 164/3.

## 4. Which quantity governs which job (#3242 vs the field engine)

| | `at_completion` jobs (every live job today) | `batch` jobs (switch on; staging only today) |
|---|---|---|
| Quantity rule | #3242 (KI-185), if it merges: planned quantity × sprayed acres ÷ planned acres | This contract: tank contents spread by logged acres |
| Stock | at completion, the same scaled quantity | once at load confirmation (2.1); never at completion |
| Where it is billed | today's legacy routes until `field_billing_start_date` is set; after that, finished and billed in Chem Man (B14, `CONTRACT-batch-stock.md` §2) | slice 3 engine only; the legacy transfer refuses batch jobs (2.2 settlement 18) |

- A job's `stock_path` is set at creation and never changes (2.1 D1), so no job is governed by both.
- 2.5's readers return nothing and its job and load actions refuse for a non-batch job (the tolerance setter is global and has no job). 2.5 reads no `application_record_fields`, `_job_sprayed_*` or #3242 helper. It re-emits only batch-path functions (`close_field_job`, `_field_load_carried_mix`); it changes no function, grant or trigger that #3242 changes (`_complete_job_replay_impl_20261015`, `_transfer_job_to_invoice_intent_impl_20260908`, `_sync_quote_job_reservations`). `close_field_job` already writes `application_records` for batch jobs (2.2) and keeps doing so.
- **This does not release #3242's hold.** It still waits for Taha's GitHub Approve (Mason, 2026-12-06).

## 5. Close decision table (`close_field_job` after 2.5)

The 2.2 and #3188 refusals stay as they are and run first; 2.5 adds the rows marked **new**. "Invoice" says only whether **2.5's** checks stop a draft; the slice 3 engine still applies B1, B14 (switch-on date, Chem Man mark), the unsprayed-end rule and B7 (a genuinely all-$0 payer gets no invoice; an unpriced line gets a pricing-pending invoice).

| Situation | Close | Invoice (2.5's part) | Office way out |
|---|---|---|---|
| Missing field, reported acres left, positive pass with no field or segment, unreviewed duplicate, leftover not recorded for the current revision, zero active acres | Blocks (2.2) | — | fix the pass, close acres, record leftover, unsprayed end |
| Carrier rate missing, unconverted CRX input or carried input, mid-tank add, unmeasured dose, history too long, filed blend ticket | Blocks (2.2) | — | as the message says |
| Tank over-sprayed (#3188), not accepted | Blocks `LEFTOVER_TOO_LARGE` | — | fix numbers or Accept |
| **new** A pass over the label maximum with no matching note | **Blocks `FIELD_JOB_CLOSE_LABEL_NOTE`** | — | write the note |
| **new** Waste above tolerance, or unknown | Flag | — | optional: approve, lower, fix numbers |
| **new** Unallocated product on a load, unresolved (1.12) | **Blocks `FIELD_JOB_CLOSE_UNALLOCATED`**; stays on the review list even after its jobs close | not billed (Q1) | link the work, correct the leftover (carry/tote), or write off with a reason |
| **new** Rate check above tolerance | Flag | — | optional: lower with a reason |
| **new** Measured adjustment out of date | Flag | raw used bills | optional: re-enter |
| **new** Shared load not settled, or an upstream load's leftover not current | Closes | Draft refused | wait, record the leftover, or settle by hand |
| **new** Label max not comparable; planned unknown | Flag | — | — |
| Mix differs, stock short, extra field, extra acres, kept second pass | Flag (2.1/2.2) | — | optional |
| Substitute with no price | Flag | drafts; posting held (M9) | price it |
| Clean job | **Closes in one click** | not stopped by 2.5 | — |

Two new blockers: the label note is already "note needed to close" in `SPEC.md` stage 8 (G6); unresolved unallocated product follows Mason's Question 1 answer (2026-12-07).

## 6. State, permissions and rollout

- Rules that always hold: usage is derived, never stored; every stored 2.5 row is append-only; no 2.5 action moves stock or writes a load revision (a hand-settle leftover goes through 2.1's own logic); the same figures feed the review, the close, the engine and the reports.
- Permissions: new tables have RLS on, an office-only `SELECT` policy, and `INSERT`/`UPDATE`/`DELETE` (and column privileges) revoked from `anon` and `authenticated`. Public 2.5 functions: `EXECUTE` revoked from `PUBLIC` and `anon`, granted to `authenticated`, with inside checks: an active admin, or an active sales rep without `jobs` in `denied_pages` (`_field_work_is_office`); then the action's rule (Q2); then the ids. Internal helpers (the transfer helper, the allocator, version hashes) are revoked from every API role. The slice 3 engine calls the readers inside its own definer functions for the same signed-in office user; it adds no crew grant.
- Existing rows: no backfill. Read-only check at apply: `SELECT count(*) FROM jobs WHERE stock_path = 'batch'` (0 live today).
- Rollout: database first, compatible with the deployed app (signatures unchanged; the new close refusal reaches batch jobs only, which exist on staging only). Until the office close screen ships with the note control, a staging batch job over the label max is closed by calling `save_field_label_max_note` then `close_field_job` as an office user (the 2.2 thin-run pattern). An in-flight batch job finishes after the switch is turned off (2.2 proof 16 rerun). `field_batch_stock_enabled` stays off in production until 2.5, the slice 3 engine, corrections, the office close screen with its note control, and a working S35 dry-load path are live; #3188 ships with or after #3286.
- Owned elsewhere: the "sprayed, not billed" list and its counts (office screens lane with the slice 3 switch-on date); draft stale marks and posted-set flags (slice 3 engine, reading 1.6).

## 7. Proof cases

**On the 2.5 schema** (disposable database migrated to the staging schema, real roles, through the real entry points; never production):

1. C1 exactly, including the tank measures, the filed rate and a one-call close.
2. C2: 15 / 22.5 / 37.5 / 60 and 75 = 40 + 35; draft-readiness predicate false while L4 is unsettled; hand settle with the leftover already recorded appends only; with a different leftover refused; with none recorded it writes one leftover and one settlement, and a lost-response retry returns both once; the paper pass moves job 1 to exactly 225/17 and changes job 1's usage version but not L4's physical version.
3. A two-hop carry chain (L1 → L2 → L3) with a correction on L1 while L1's jobs are open and L3's job is closed: the physical totals reconcile exactly; L2's and L3's physical versions change; `field_job_usage_final` for L3's job stays true and its usage version changes. A carry recorded but not yet taken shows as outstanding. L1 corrected after L2 claimed its carry: L1's carried out still equals L2's claimed carry.
4. An impossible carry: 10 gal X in 100 gallons, 150 recorded `carried`: L1 carries out exactly 10 (copied, no division), the taker gets 10 in billing and in the filed dose; the gauge stays 150 and flagged.
5. `to_tote` 80 of 100 gallons: 8 gal of 10 removed, used 2.
6. C3 including the leftover re-record and the separate legal assertions; the adjustment sequence (resend, 57.0, 57.2, concurrent, above raw, blank reason, clear then state restored); an adjustment on a load whose other job is closed but not invoiced is accepted and that job's usage version changes; refused once that job is invoiced.
7. C4 including the unconverted CRX input (close refused) and the unconverted Customer-supplied input (close allowed, shared by acres, $0, no stock row); stock reconciles per (load, product, location, unit) including the C3 credit and a correction that changes the warehouse.
8. C5, C6 and C9's quantities exactly; C6's three ways out, the lapse after a correction, a write-off with stale quantities refused, a resent write-off returning the saved result once, and the shared-L2 write-off resolving both jobs; with the tolerance set to 7: 7% exactly no flag, just above flagged, both directions for the rate check; the setter refuses 0, 26, a non-number, a stale expected value and a non-admin.
9. C7, every bullet.
10. Rate check with a substitute (X planned, only Y in the tank: X −100%, Y "not in recipe") and one job's unconvertible rate ("planned unknown").
11. Mixed sources: the same product from CRX stock and Customer-supplied on one load and from two warehouses: separate keys, the Customer key $0 in the estimate; the dollar difference is the difference of two once-rounded estimates (a 0.5-unit plan and 1-unit actual at 1 cent show 0 cents).
12. Roles: admin and sales rep, including a rep acting on another rep's job (Q2); sales rep with `jobs` denied, inactive rep, applicator, inactive applicator, mix-site account, driver, entity_recipient, anon refused on every 2.5 function and on `SELECT` of every 2.5 table; direct writes refused for admin and rep; ids from another job refused; internal helpers not callable by `authenticated`; no crew reader returns money.
13. `at_completion` job: every 2.5 reader returns nothing and every job or load action refuses; the existing legacy completion and transfer suites (and #3242's prover once merged) pass unchanged; catalog check that 2.5 changed no function, grant or trigger #3242 changes.
14. Races (two sessions): adjustment vs `correct_field_load`, settle vs pass save, approval vs pass save (both succeed; the approval then out of date), close vs adjustment, close on job 1 vs a pass on job 2 sharing a load and a carry, a carry claimed while an action is discovering its lock set (refused, retried); no deadlock; each ends whole.
15. A new adjustment after another job on the load closed: `adjust_field_load_usage` succeeds until that job is invoiced; a second job's close after an existing adjustment is not refused for it; waste approval and label note on a closed, uninvoiced job: allowed.

**Integration requirements for the slice 3 engine** (cannot run on the 2.5 schema; listed so the engine PR proves them): C9's half cent from the job share; the draft refused while `field_load_is_settled` or `field_job_usage_final` is false, checked in the draft transaction; a stale draft after a field or spray-date move with the same acres (B5 payer change); posted sets flagged, never changed; B14 exclusions, the unsprayed end and B7's two $0 cases; the engine calling the readers as the signed-in office user.

## Questions for Mason (money rules; the build waits for answers)

1. **A tank that has product in it but no acres logged against it (all the spraying was linked to another tank): does that product bill to the customer?**
   **Answered (Mason, 2026-12-07):** "yes but need to make sure we account for it abs doesnt get lost in system." Not billed, and it must be resolved before the job closes: link the work, correct the leftover, or write it off with a reason (1.12).
2. **Who may lower a tank's billed amount and settle a shared tank by hand?** (Approving waste and writing label notes stay with any office user, as already decided.)
   **Answered (Mason, 2026-12-07):** "office admin or reps can settle bills." Any office user (an active admin, or an active sales rep without `jobs` denied), on any job, including another rep's; actor and reason recorded every time, a resend never counts twice. Applicators and other roles: never.
3. **May the office raise a tank's billed amount above what the tank numbers show (for example a jug count says more went in than was typed)?**
   Recommended: **No.** Only lower, with a reason. If more really went in, the office corrects the load, which also takes the extra stock, so the bill and the stock never disagree.

4. **Splitting a tank's product across jobs and fields often gives endless decimals (one third of a gallon). How exact must a customer's charge be?** (Astra round 3: the decimal approach has drawn a BLOCKER in every review round, so by the AGENTS.md stop rule this comes to you instead of another patch.)
   **Answered (Mason, 2026-12-07): "q4 yes" = A.** Exact fractions until the one rounding to the cent per job and product (1.2).

## Review status (Astra, gpt-6.2-astra high)

| Round | Version | Verdict | Outcome |
|---|---|---|---|
| 1 | v1 | NEEDS-WORK 34 | v2 adopted carry capping, the usage key, bounded adjustments, the waste flag per SPEC, settlement fixes and wider invalidation |
| 2 | v2 | NEEDS-WORK 44 (10 of 34 fixed) | v3 adopted claimed-carry precedence, job-level shares, separate physical vs billed reconciliation, per-segment label check, usage versions, engine integration list |
| 3 | v3 | NEEDS-WORK 36 (most round-2 items fixed) | **Stopped (AGENTS.md three-round rule):** the share-precision mechanism (R1-3, V1, V2, V13) drew a BLOCKER in rounds 1, 2 and 3 → Question 4 (Mason chose exact fractions; written into 1.2). Open, to fix in v4 after Mason's answers: V3 waste approval bound to the waste figures; V4 outgoing claimed gallons in the physical version and waste product at mixed concentration; V5 hand settlement and predicate use one definition; V6 the slice 3 refresh and post re-check settlement and finality under lock; V7/V8 corrections of a source tank or a closed shared tank route through slice 3 corrections; V9 measurements bound to their own key's inputs; V10 non-recursive version inputs; V11 incomparable units kept apart in rate and label checks; V12 per-load dollar view; V14 a zero-held source with a claimed carry; V15 `TRUNCATE` checked on audit tables; V16 one note across a field's passes; and the partly-fixed round-1/2 items in the round 3 text |

Full review text: the lane notes folder (`lane-c-astra/round1–3.md`), not in the repo.

## Follow-ups (not 2.5)

- 2.2's `MEASURED_DOSE_REQUIRED` refuses a pass on a tank with finished + carried-in gallons of 0, so S35's dry load with no water cannot close today. How a dry dose is filed needs a decision and a fix before S35 is re-proved (database lane); the production switch stays off until then (section 6).
- Office-typed paper passes dated before the load was confirmed are not checked by the database (the phone refuses them, #3265).
- Docs drift (with `NEXT-STEPS-2026-12-07.md` › Other): `CONTRACT-batch-stock.md` §2 carried-mix divisor ("÷ finished gallons" → "÷ finished + carried-in gallons", capped at the whole tank); `SPEC.md` stage 8 "Leftover recorded" row (1.4).
