# Decision Log

## 2026-12-18 — v0.5.0: release apply reviews report Mason's accepted known issues as tracked MEDs

**Decision (Mason, Slack DM to Taha).** 2026-12-15: "I accept them as known issues ... Skip them, or anything else rare that's holding the release ... Use your judgment, including the documented accept-a-reviewed-risk route you suggested." 2026-12-16: the permissions and who-can-see-what items "don't let those edge cases hold up the release. Log them as known issues." Taha (2026-12-15) asked that this be a documented route sent as a PR, not a loosened gate.

**Why:** the combined v0.5.0 apply review found new rare HIGHs in every round (rounds 1–3 on 2026-12-18: 4, 1, 3), mostly who-can-see-what timing and refusal-message cases, and the apply gate had no way to accept one.

**What this implies:** the two apply reviewer charters list each accepted defect by object for the current release only; a matching finding is MED tagged KNOWN-ISSUE and tracked in `docs/manual/known-issues.d/`. Anything else keeps its severity, and a finding that can write or keep a wrong money, stock, quantity or acreage figure is never covered. The list is emptied when the release ships.

## 2026-11-27 — Field app: a line's vendor is where we got the product; "Customer" is a vendor

**Decision (Mason, Slack #crx-work reply to Taha, 2026-11-27).** The vendor on a product line is always where we got the product, changeable per line. A grower's own product uses the vendor "Customer", linked to that customer, and prints "(customer)"; it bills $0 but stays on the application record and year-end summary. "Customer supplied" derives from vendor = Customer and is never set on another vendor's line. A customer's dropped-off chemical can be kept in our inventory under vendor Customer, linked to them, without price; it is theirs and is never sold to another customer or counted as ours in stock holds or the purchasing plan.

**Why:** Taha found that the slice 2 brief (#2595) set `customer_supplied` on vendor lines, which would print a vendor's product as "(customer supplied)" on application records.

**Replaces:** part of SPEC decision 2026-11-24 h ("no customer-to-vendor link").

**Split agreed with Taha 2026-11-27:** our slice 2.1 adds the "Customer" vendor (linked to the customer) and customer-owned stock; Taha changes the stock holds and purchasing plan so a line or stock whose vendor is Customer is never held, planned or sold as ours (his PR, after the 2026-11-28 release), and reviews 2.1. Agents do not edit his holds or purchasing-plan code. Details: `docs/plans/field-application/SPEC.md` decision 2026-11-27.

## 2026-11-23 — #2381: Mason owner-accepted 4 Sol finding(s) at `fd461adc8c3b`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2381 at `fd461adc8c3b` (base `3dd8f9bbf7dc`) found 4 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (BLOCKER) at `docs/plans/2026-11-23-par1-epa-correction-on-CONTRACT.md:171`, text sha256 `c6211f75f3f6827d` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c5b1b0090f3c)
- Finding 2 (HIGH) at `supabase/migrations/20270227100000_parent_epa_correction_on.sql:292`, text sha256 `317f9335d98b1a3b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c5b1b0090f3c)
- Finding 3 (HIGH) at `supabase/migrations/20270227100000_parent_epa_correction_on.sql:292`, text sha256 `55b0d7529cde224e` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c5b1b0090f3c)
- Finding 4 (HIGH) at `supabase/migrations/20270227100000_parent_epa_correction_on.sql:278`, text sha256 `79d234fe026226c7` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c5b1b0090f3c)
## 2026-11-22 — #2267: Mason owner-accepted 3 Sol finding(s) at `7e90626998c0`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2267 at `7e90626998c0` (base `6aceb0747958`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224140000_piksi_mg_to_grams.sql:262`, text sha256 `bcfd6d2c4680adba` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b09ed7a3e8c1)
- Finding 2 (HIGH) at `scripts/smoke/piksi-grams-reverse.sql:191`, text sha256 `6e910988df185ccd` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b09ed7a3e8c1)
- Finding 3 (HIGH) at `supabase/baselines/one-shot-migrations.json:30`, text sha256 `0d413581cc1ff016` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b09ed7a3e8c1)

## 2026-11-22 — #2267: Mason owner-accepted 1 Sol finding(s) at `b1be0affc85a`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2267 at `b1be0affc85a` (base `a7785529318b`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270221100000_piksi_mg_to_grams.sql:254`, text sha256 `3ab8b570a2b4a050` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref e79a38c34bef)

## 2026-11-22 — KI-114 (#1958): Piksi Dust is grams everywhere, same prices

**Decision (Mason, 2026-11-22, in the bug-captain session: "Yes, grams (Recommended)"; and in the Lane C session: "piksi dust is in grams we billed like mg but it is grams and all mg need changed to gram price is same as grams etc").** This supersedes the 2026-11-13 "MG means milligrams" decision. Every Piksi `MG` label (products, groups, stock, order, delivery and PO lines, receipts) becomes `g` with no quantity or price changed; the four older Plus delivery lines that still say "Dry oz" become `g` too ("all"). This replaces the 2026-11-13 reading ("MG means milligrams") used by `20270121100000` and the 2026-11-17 "keep both on today's values" choice. Migration `20270303180000_piksi_mg_to_grams`; contract `docs/plans/2026-11-22-ki114-piksi-grams-CONTRACT.md`. Releasing Piksi from the rate cut-over hold list stays a separate step.
## 2026-11-24 — Field billing rounds like chemical sales; field app goes live in slices

**Decision (Mason, in chat, 2026-11-24: "billing logic and rounding etc matches chemical sales"; "my newest answers beat old answer so remove conflicting older answers").** Field invoices use the chemical-sale split rule (others rounded down, the job's customer takes the rest; largest share if the customer has 0%), and each product is priced once per job, so a job never bills more than gallons × price (1 gal at 10.01 over two fields = 5.01 + 5.00). Replaces the 2026-11-24 morning "closest to exact" answer. Go-live in slices: who pays and paperwork, then crew on CRX, then billing on a switch-on date Mason picks; Chem Man bills until then. Partial hold release, leftover claims, one-click bill actual used and the duplicate-load flag move to spring.
**Why:** one rounding rule customers see on every invoice; the extra-cent bug is gone; less to build before February.
**What this forbids/implies:** the field kit (`docs/plans/field-application/`) is now master copies only; the 2026-11-08 build sheet and backlog were removed (git history) and their still-valid rules live in `CONTRACT-who-pays.md` and `CONTRACT-field-billing.md`, so older entries' links to them point at history. On an even split the grower can carry up to one cent more per other payer on each line. Per-payer prices on one field also wait for spring; if the mixer tablet account is late, mixers use their own logins.

## 2026-11-22 — #2217: Mason owner-accepted 1 Sol finding(s) at `e197b9d15d20`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2217 at `e197b9d15d20` (base `6e77a9e7a5e2`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `docs/plans/2026-11-21-driver-available-deliveries-CONTRACT.md:189`, text sha256 `f9bb6a325e5e9451` (the wording stays with the proof, not here)
  Mason's reason: drivers will reopen the app before go live (ref dfc1fa09484a)

## 2026-11-22 — #2217: Mason owner-accepted 1 Sol finding(s) at `1781bf249fd2`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2217 at `1781bf249fd2` (base `ab0f6cdfc7ae`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `docs/plans/2026-11-21-driver-available-deliveries-CONTRACT.md:189`, text sha256 `5b2dacfd3fce03b9` (the wording stays with the proof, not here)
  Mason's reason: drivers will reopen the app before go live (ref 1cec6671310f)

## 2026-11-22 — #2217: Mason owner-accepted 1 Sol finding(s) at `15153d2a666e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-22).** Sol's review of PR #2217 at `15153d2a666e` (base `17a72d0ee032`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `docs/plans/2026-11-21-driver-available-deliveries-CONTRACT.md:189`, text sha256 `e2e592cbe2a95507` (the wording stays with the proof, not here)
  Mason's reason: drivers will reopen the app before go-live (ref b7022addabd2)
## 2026-11-24 — Rate switch: a label maximum whose unit cannot be compared needs no over-label reason

**Decision:** switching a product group to its approved rate asks for a typed over-label reason only when the rate is above a label maximum the app can compare; a maximum whose unit or basis it cannot compare ("not checked") lets the switch through with no reason, as Rate Review's own approval does. Mason, 2026-11-24, answering P1's Sol round 2 HIGH: "No, keep as is".
**Why:** one rule in both places; the switch publishes a rate Rate Review already approved under that rule.
**What this forbids/implies:** do not add a reason requirement for "not checked" to the switch alone (`20270301200000_rate_switch_recheck.sql`); a change to this rule changes Rate Review too and needs Mason's new decision.

## 2026-11-23 — Terra is the final review for ordinary code; Sol stays on money, inventory, database and logins

**Decision (Mason, in chat, 2026-11-23: "i want docs, simple edits etc to not spend 20 min waiting on sol … keep sol on money, database, and inventory … use terra where we can for final review", then chose A on each question and "Yes, build it").** Reverses part (3) of the 2026-11-06 entry ("Terra is not added as a second reviewer"). Docs and wording with no app code get no Codex review; ordinary code off `docs/reference/sol-required-paths.md` gets ONE `gpt-6.1-terra`/`high` final review (`node scripts/luna-review.mjs --terra`) instead of Luna rounds or Sol; Sol-list changes keep Luna then Sol. A large or unclear change may choose Sol; no size limit is enforced. Terra is advisory: no gate checks for it and it never counts as the Sol proof.
**Why:** agents were running Sol (~20 minutes) on docs and simple edits that no gate requires, because the ladder named no lighter final review. Terra is faster and cheaper than Sol and stronger than Luna; the risky paths keep the same gates.

## 2026-11-23 — Release #2388 Sol HIGH 1: drivers see farm contacts only for their own deliveries

**Decision (Mason, in chat, 2026-11-23: fix all three release findings before release).** Replaces the 2026-11-21 "drivers may see name, phone, email and delivery address for every farm" part of the #2161 entry. `get_driver_customers` now answers only a driver who still has the Deliveries or My Route page, and only for farms on their own not-deleted, not cancelled or voided deliveries that are open, scheduled from yesterday on, or completed since yesterday (`20270228150000_driver_farm_lookup_scope.sql`). Never the financial fields, as before.
## 2026-11-23 — #2364: Mason owner-accepted 7 Sol finding(s) at `67c24bf16161`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2364 at `67c24bf16161` (base `3dd8f9bbf7dc`) found 7 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/DeliveryDetail.tsx:842`, text sha256 `72da35a23d0ee1c6` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b7629205c86f)
- Finding 2 (HIGH) at `src/pages/DeliveryDetail.tsx:860`, text sha256 `cb63feb9add7d837` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d0a4fc3887a2)
- Finding 3 (HIGH) at `src/pages/DeliveryDetail.tsx:3332`, text sha256 `fdb4cf900b71e4d5` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d0a4fc3887a2)
- Finding 4 (HIGH) at `src/pages/DeliveryDetail.tsx:857`, text sha256 `791249ddc2e34fb2` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d0a4fc3887a2)
- Finding 5 (HIGH) at `src/pages/DeliveryDetail.tsx:694`, text sha256 `8bdd3375bb19c76b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b7629205c86f)
- Finding 6 (HIGH) at `src/pages/DeliveryDetail.tsx:847`, text sha256 `54747ba83878958b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d0a4fc3887a2)
- Finding 7 (HIGH) at `src/pages/DeliveryDetail.tsx:3328`, text sha256 `ea8b822d5b28cd91` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b7629205c86f)

## 2026-11-23 — #2364: Mason owner-accepted 3 Sol finding(s) at `98c8c9897fec`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2364 at `98c8c9897fec` (base `5b549b9e4f2f`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/DeliveryDetail.tsx:839`, text sha256 `f5151f234f7425fa` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 55666ce4c535)
- Finding 2 (HIGH) at `src/pages/DeliveryDetail.tsx:857`, text sha256 `039117bb703021ba` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 55666ce4c535)
- Finding 3 (HIGH) at `src/pages/DeliveryDetail.tsx:3327`, text sha256 `0f7b61b050aa1d57` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 55666ce4c535)

## 2026-11-23 — #2170: Mason owner-accepted 4 Sol finding(s) at `a939d02c9667`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2170 at `a939d02c9667` (base `015566676500`) found 4 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270227170000_job_completion_missing_stock_rows.sql:183`, text sha256 `78111d0360bedbaa` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 4125f6dd1f27)
- Finding 2 (HIGH) at `supabase/migrations/20270227170000_job_completion_missing_stock_rows.sql:182`, text sha256 `97a5579d34ea3f3e` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 4125f6dd1f27)
- Finding 3 (HIGH) at `supabase/migrations/20270227170000_job_completion_missing_stock_rows.sql:183`, text sha256 `3e465f6c5fa0c68a` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 4125f6dd1f27)
- Finding 4 (HIGH) at `supabase/migrations/20270227170000_job_completion_missing_stock_rows.sql:118`, text sha256 `0b3f6fae33f22310` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 4125f6dd1f27)

## 2026-11-23 — #2170: Mason owner-accepted 3 Sol finding(s) at `20c50d55c114`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2170 at `20c50d55c114` (base `c2a85624e19a`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270226120000_job_completion_missing_stock_rows.sql:182`, text sha256 `da0be87da49c87dc` (the wording stays with the proof, not here)
  Mason's reason: rare and safe: nothing is half-saved, worst case a short wait or one completion must be redone (ref 4db4a73ed8e7)
- Finding 2 (HIGH) at `supabase/migrations/20270226120000_job_completion_missing_stock_rows.sql:183`, text sha256 `2758b9a6db65d177` (the wording stays with the proof, not here)
  Mason's reason: rare and safe: nothing is half-saved, worst case a short wait or one completion must be redone (ref 4db4a73ed8e7)
- Finding 3 (HIGH) at `supabase/migrations/20270226120000_job_completion_missing_stock_rows.sql:183`, text sha256 `a97304522644db69` (the wording stays with the proof, not here)
  Mason's reason: rare and safe: nothing is half-saved, worst case a short wait or one completion must be redone (ref 4db4a73ed8e7)

## 2026-11-23 — #2170: Mason owner-accepted 2 Sol finding(s) at `a1926307688b`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2170 at `a1926307688b` (base `42039d705cc1`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224170000_job_completion_missing_stock_rows.sql:183`, text sha256 `404b7da3333fcead` (the wording stays with the proof, not here)
  Mason's reason: rare and safe: nothing is half-saved, worst case a short wait or one completion must be redone (ref 32353c0230e6)
- Finding 2 (HIGH) at `supabase/migrations/20270224170000_job_completion_missing_stock_rows.sql:183`, text sha256 `7d3f1d1bb2cd69ed` (the wording stays with the proof, not here)
  Mason's reason: rare and safe: nothing is half-saved, worst case a short wait or one completion must be redone (ref 32353c0230e6)

## 2026-11-21 — Job completion waits to create a first stock row, the way deliveries do

**Decision (Mason, this task, 2026-11-21).** Two field jobs that finish together and both need a Main Warehouse stock row that does not exist yet must both finish. Stock ends at the sum of what they used. One job must not fail and need a retry. This is the delivery rule from #2045, applied to job completion. It narrows the 2026-11-18 acceptance of that deadlock as a non-issue, which stopped further patches on #1940; deliveries were fixed after that, and jobs were the piece still open (#2121). Rush-order stock rows stay on #2121.
## 2026-11-23 — #2372: Mason owner-accepted 3 Sol finding(s) at `7d3bebb5aeb7`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2372 at `7d3bebb5aeb7` (base `015566676500`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:96`, text sha256 `2b543c4a8e4e38b5` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref cb4b852f3709)
- Finding 2 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:99`, text sha256 `bafc22425cfe9fea` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref cb4b852f3709)
- Finding 3 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:51`, text sha256 `40b54920e9b17d4c` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref cb4b852f3709)

## 2026-11-23 — #2372: Mason owner-accepted 4 Sol finding(s) at `99b9e9ba7e0e`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2372 at `99b9e9ba7e0e` (base `2a4b17f13baa`) found 4 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:51`, text sha256 `3d60ebdec0dcb4ec` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 3949b4d093b4)
- Finding 2 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:96`, text sha256 `a44329d5a48b94b3` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 3949b4d093b4)
- Finding 3 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:79`, text sha256 `5f10a71b9616c61e` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 3949b4d093b4)
- Finding 4 (HIGH) at `supabase/migrations/20270227160000_rate_cutover_refuses_unrestorable.sql:99`, text sha256 `dc2d5bb0b45ec653` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 3949b4d093b4)
## 2026-11-23 — #2248: Mason's earlier skip carried to 5 repeat Sol finding(s) at `47d594e25f95`

**Carried automatically (2026-11-23).** Sol's full review of PR #2248 at `47d594e25f95` (base `f91774df22ea`) found 5 BLOCKER/HIGH finding(s); Sol marked each the same as one Mason skipped on this pull request.
- Finding 1 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:105`, text sha256 `4126081fa8fba083`: carried from ref a01e8b2547a1 at `2c46e6d242ff` to `47d594e25f95`; Sol marked it the same
- Finding 2 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:113`, text sha256 `ed73e8847ce2751f`: carried from ref a01e8b2547a1 at `2c46e6d242ff` to `47d594e25f95`; Sol marked it the same
- Finding 3 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:116`, text sha256 `b1d7cacf6d92b881`: carried from ref a01e8b2547a1 at `2c46e6d242ff` to `47d594e25f95`; Sol marked it the same
- Finding 4 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:154`, text sha256 `fdcd29918ecd0586`: carried from ref a01e8b2547a1 at `2c46e6d242ff` to `47d594e25f95`; Sol marked it the same
- Finding 5 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:257`, text sha256 `0ba7ad6523e3e450`: carried from ref a01e8b2547a1 at `2c46e6d242ff` to `47d594e25f95`; Sol marked it the same

## 2026-11-23 — #2248: Mason owner-accepted 5 Sol finding(s) at `a9f282bc7b09`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2248 at `a9f282bc7b09` (base `3dd8f9bbf7dc`) found 5 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:105`, text sha256 `e97b7427fefb3576` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a01e8b2547a1)
- Finding 2 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:113`, text sha256 `5fc32abb80f0166a` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a01e8b2547a1)
- Finding 3 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:116`, text sha256 `772b908beab04ba1` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a01e8b2547a1)
- Finding 4 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:154`, text sha256 `e4e00227b1c6e3ca` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a01e8b2547a1)
- Finding 5 (HIGH) at `supabase/migrations/20270227120000_po_vendor_link.sql:257`, text sha256 `215e683e9440f958` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a01e8b2547a1)

## 2026-11-23 — #2248: Mason owner-accepted 4 Sol finding(s) at `b8e98b96bc76`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2248 at `b8e98b96bc76` (base `3bae6de0f2aa`) found 4 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270226140000_po_vendor_link.sql:105`, text sha256 `f4d2e0966879e620` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref be8c4e200812)
- Finding 2 (HIGH) at `supabase/migrations/20270226140000_po_vendor_link.sql:113`, text sha256 `329c67dbb617fc4a` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref be8c4e200812)
- Finding 3 (HIGH) at `supabase/migrations/20270226140000_po_vendor_link.sql:154`, text sha256 `bae46cfecc8b8ca5` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref be8c4e200812)
- Finding 4 (HIGH) at `supabase/migrations/20270226140000_po_vendor_link.sql:257`, text sha256 `7d08fe11a5c45869` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref be8c4e200812)

## 2026-11-22 — #2248: Mason owner-accepted 4 Sol finding(s) at `3c21932f1d32`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2248 at `3c21932f1d32` (base `6aceb0747958`) found 4 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224150000_po_vendor_link.sql:93`, text sha256 `cd02e7cc7a140ec7` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 5ab1851b81b5)
- Finding 2 (HIGH) at `supabase/migrations/20270224150000_po_vendor_link.sql:95`, text sha256 `b8e61dfbb6d379bb` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 5ab1851b81b5)
- Finding 3 (HIGH) at `supabase/migrations/20270224150000_po_vendor_link.sql:247`, text sha256 `75b7cbbe04a0db27` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 5ab1851b81b5)
- Finding 4 (HIGH) at `supabase/migrations/20270224150000_po_vendor_link.sql:282`, text sha256 `15a71b28eed51e13` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 5ab1851b81b5)

## 2026-11-22 — #2248: Mason owner-accepted 2 Sol finding(s) at `f8ec641a8de9`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2248 at `f8ec641a8de9` (base `bdd733f9b071`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224150000_po_vendor_link.sql:94`, text sha256 `4797e988388a23ab` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 0ef975a607d3)
- Finding 2 (HIGH) at `supabase/migrations/20270224150000_po_vendor_link.sql:141`, text sha256 `b2cf0efa72ae067e` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 0ef975a607d3)

## 2026-11-22 — #2248: Mason owner-accepted 3 Sol finding(s) at `5de9ea34eb65`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2248 at `5de9ea34eb65` (base `a7785529318b`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270217130000_po_vendor_link.sql:95`, text sha256 `0721da6a38581ad1` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 326ba930acf4)
- Finding 2 (HIGH) at `supabase/migrations/20270217130000_po_vendor_link.sql:92`, text sha256 `35ee9e3a32e7a739` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 326ba930acf4)
- Finding 3 (HIGH) at `supabase/migrations/20270217130000_po_vendor_link.sql:247`, text sha256 `1790af9de30452a0` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 326ba930acf4)
## 2026-11-23 — #2337: Mason owner-accepted 3 Sol finding(s) at `4c8c43249b67`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2337 at `4c8c43249b67` (base `2a4b17f13baa`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:2918`, text sha256 `b08949ec6eff6613` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 40bd26e7f564)
- Finding 2 (HIGH) at `src/pages/JobDetail.tsx:5513`, text sha256 `789804598375ae0a` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 40bd26e7f564)
- Finding 3 (HIGH) at `src/pages/JobDetail.tsx:2935`, text sha256 `4d4729381240b9b8` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 40bd26e7f564)

## 2026-11-23 — #2337: Mason owner-accepted 3 Sol finding(s) at `cd5f79b8e0e2`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2337 at `cd5f79b8e0e2` (base `e499bdbe9450`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:2896`, text sha256 `5bde7b41dd16c020` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d6dcdbb4e90e)
- Finding 2 (HIGH) at `src/pages/JobDetail.tsx:5459`, text sha256 `81c2c4e9e10c21a1` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d6dcdbb4e90e)
- Finding 3 (HIGH) at `src/pages/JobDetail.tsx:2903`, text sha256 `fca1b8826d90146d` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref d6dcdbb4e90e)

## 2026-11-23 — #2358: Mason owner-accepted 8 Sol finding(s) at `d5b0cb8da2bd`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2358 at `d5b0cb8da2bd` (base `3dd8f9bbf7dc`) found 8 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:5174`, text sha256 `5d8aaeb60ff4b6f0` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 2 (HIGH) at `src/pages/JobDetail.tsx:4946`, text sha256 `0d804e696d80fea7` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 3 (HIGH) at `src/components/jobs/JobAttachments.tsx:288`, text sha256 `fbd6ba9544733c59` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 4 (HIGH) at `src/pages/JobDetail.tsx:4960`, text sha256 `2a2221ce00e13e39` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 5 (HIGH) at `src/pages/JobDetail.tsx:1847`, text sha256 `9e913d15613f7d05` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 6 (HIGH) at `src/pages/JobDetail.tsx:3905`, text sha256 `8bcdf4f7753cf782` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 7 (HIGH) at `src/pages/JobDetail.tsx:3325`, text sha256 `bb67d341e6d06be4` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)
- Finding 8 (HIGH) at `src/pages/JobDetail.tsx:709`, text sha256 `4dbb8aeaf0f2c75b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 7d1490af6143)

## 2026-11-23 — #2358: Mason owner-accepted 6 Sol finding(s) at `a41ec1170a54`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2358 at `a41ec1170a54` (base `70755dfe6f00`) found 6 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:5174`, text sha256 `5d8aaeb60ff4b6f0` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 90d9625dd458)
- Finding 2 (HIGH) at `src/pages/JobDetail.tsx:4946`, text sha256 `0d804e696d80fea7` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 90d9625dd458)
- Finding 3 (HIGH) at `src/pages/JobDetail.tsx:1847`, text sha256 `9e913d15613f7d05` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 90d9625dd458)
- Finding 4 (HIGH) at `src/pages/JobDetail.tsx:4960`, text sha256 `2a2221ce00e13e39` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 25f08ad94619)
- Finding 5 (HIGH) at `src/pages/JobDetail.tsx:3325`, text sha256 `bb67d341e6d06be4` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 25f08ad94619)
- Finding 6 (HIGH) at `src/pages/JobDetail.tsx:709`, text sha256 `34987d3ae445f70b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 25f08ad94619)

## 2026-11-23 — #2358: Mason owner-accepted 3 Sol finding(s) at `fbb9e843d58a`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2358 at `fbb9e843d58a` (base `3bae6de0f2aa`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:5166`, text sha256 `893ae33c605aef6b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 6cc24030ac43)
- Finding 2 (HIGH) at `src/pages/JobDetail.tsx:4952`, text sha256 `0dcea86f0e3caeff` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 6cc24030ac43)
- Finding 3 (HIGH) at `src/pages/JobDetail.tsx:1847`, text sha256 `01aa2c1e83be718f` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 6cc24030ac43)
## 2026-11-23 — #2323: Mason owner-accepted 6 Sol finding(s) at `883d1dc5dc08`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2323 at `883d1dc5dc08` (base `70755dfe6f00`) found 6 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270226173000_drop_inert_delivery_short_stock_trigger.sql:53`, text sha256 `a80606facf350cc4` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 20ef5940f37e)
- Finding 2 (HIGH) at `scripts/smoke/inventory-edge-cases-1942-reverse.sql:48`, text sha256 `249c334ba717d53b` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 20ef5940f37e)
- Finding 3 (HIGH) at `scripts/smoke/single-short-stock-warning-reverse.sql:16`, text sha256 `9d76cbd19056bfbd` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 20ef5940f37e)
- Finding 4 (HIGH) at `scripts/smoke/single-short-stock-warning-reverse.sql:24`, text sha256 `1ff52e10dc3cde86` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 20ef5940f37e)
- Finding 5 (HIGH) at `scripts/smoke/drop-inert-delivery-short-stock-trigger-reverse.sql:20`, text sha256 `32d2129b98edca50` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 20ef5940f37e)
- Finding 6 (HIGH) at `scripts/smoke/prove-drop-inert-delivery-short-stock-trigger-real-schema.mjs:120`, text sha256 `88224e97255247a3` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 20ef5940f37e)

## 2026-11-23 — #2323: Mason owner-accepted 5 Sol finding(s) at `99b6566efc1a`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2323 at `99b6566efc1a` (base `5b549b9e4f2f`) found 5 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270226173000_drop_inert_delivery_short_stock_trigger.sql:53`, text sha256 `c2655063231cd77e` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c825cfa88191)
- Finding 2 (HIGH) at `scripts/smoke/inventory-edge-cases-1942-reverse.sql:48`, text sha256 `dfac12cf31b9fd25` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c825cfa88191)
- Finding 3 (HIGH) at `scripts/smoke/single-short-stock-warning-reverse.sql:16`, text sha256 `9d76cbd19056bfbd` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c825cfa88191)
- Finding 4 (HIGH) at `scripts/smoke/drop-inert-delivery-short-stock-trigger-reverse.sql:20`, text sha256 `2f55a0e394113457` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c825cfa88191)
- Finding 5 (HIGH) at `scripts/smoke/prove-drop-inert-delivery-short-stock-trigger-real-schema.mjs:120`, text sha256 `1479e90b28371571` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref c825cfa88191)

## 2026-11-23 — #2258: Mason's earlier skip carried to 2 repeat Sol finding(s) at `a092bca8b71c`

**Carried automatically (2026-11-23).** Sol's full review of PR #2258 at `a092bca8b71c` (base `ac09b76f9877`) found 2 BLOCKER/HIGH finding(s); Sol marked each the same as one Mason skipped on this pull request.
- Finding 1 (HIGH) at `src/pages/CycleCounts.tsx:278`, text sha256 `dc59d01a4a69202a`: carried from ref 85379a983ed7 at `ede225b742c3` to `a092bca8b71c`; Sol marked it the same
- Finding 2 (HIGH) at `src/pages/CycleCounts.tsx:279`, text sha256 `1cffde4ab865ba7c`: carried from ref ac3f23505870 at `975d42607513` to `a092bca8b71c`; Sol marked it the same

## 2026-11-22 — #2258: Mason owner-accepted 1 Sol finding(s) at `bc3a7201ea7b`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2258 at `bc3a7201ea7b` (base `6aceb0747958`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/CycleCounts.tsx:278`, text sha256 `1002073490faeb54` (the wording stays with the proof, not here)
  Mason's reason: too small to eeffect anything (ref 2a2066ef4333)

## 2026-11-22 — #2258: Mason owner-accepted 2 Sol finding(s) at `22fb41ad3422`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2258 at `22fb41ad3422` (base `bdd733f9b071`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/CycleCounts.tsx:278`, text sha256 `aae4366d8301e44f` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 07edd845a7bd)
- Finding 2 (HIGH) at `src/pages/CycleCounts.tsx:279`, text sha256 `fc975c95a963b758` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 07edd845a7bd)

## 2026-11-22 — #2258: Mason owner-accepted 2 Sol finding(s) at `59cef43c12b5`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2258 at `59cef43c12b5` (base `47b378731762`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/CycleCounts.tsx:278`, text sha256 `c641f9d0631096b3` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 85379a983ed7)
- Finding 2 (HIGH) at `src/pages/CycleCounts.tsx:279`, text sha256 `56b8b47959726181` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 85379a983ed7)

## 2026-11-22 — #2258: Mason owner-accepted 2 Sol finding(s) at `389bc90baa5d`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2258 at `389bc90baa5d` (base `9c77cd3a5d22`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/CycleCounts.tsx:279`, text sha256 `331f0a93f85b220c` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref ac3f23505870)
- Finding 2 (HIGH) at `src/pages/CycleCounts.tsx:278`, text sha256 `f9d9155095ebf9c3` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref ac3f23505870)

## 2026-11-22 — #2258: Mason owner-accepted 1 Sol finding(s) at `c81e3b653b92`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2258 at `c81e3b653b92` (base `f9750a8a4b66`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/CycleCounts.tsx:279`, text sha256 `93cc29ef46522238` (the wording stays with the proof, not here)
  Mason's reason: too small won’t happen (ref 6775f6a52ea3)
## 2026-11-23 — #2247: Mason owner-accepted 6 Sol finding(s) at `3f0ff8fb7e3c`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2247 at `3f0ff8fb7e3c` (base `3bae6de0f2aa`) found 6 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270226150000_job_transfer_below_cost_whole_line.sql:298`, text sha256 `5dcd88b221a38594` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 8c2e7922ebd7)
- Finding 2 (HIGH) at `supabase/migrations/20270226150000_job_transfer_below_cost_whole_line.sql:215`, text sha256 `365719c8277f40b9` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 8c2e7922ebd7)
- Finding 3 (HIGH) at `supabase/migrations/20270226150000_job_transfer_below_cost_whole_line.sql:423`, text sha256 `ecd4a78e359ce89a` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 8c2e7922ebd7)
- Finding 4 (HIGH) at `supabase/migrations/20270226150000_job_transfer_below_cost_whole_line.sql:382`, text sha256 `77ee4da304cf4f67` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 8c2e7922ebd7)
- Finding 5 (HIGH) at `supabase/migrations/20270226150000_job_transfer_below_cost_whole_line.sql:775`, text sha256 `bbdef6769b9abdd7` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 8c2e7922ebd7)
- Finding 6 (HIGH) at `supabase/migrations/20270226150000_job_transfer_below_cost_whole_line.sql:325`, text sha256 `b8e753c1a019819f` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 8c2e7922ebd7)

## 2026-11-23 — #2247: Mason owner-accepted 6 Sol finding(s) at `e50b0e90a218`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2247 at `e50b0e90a218` (base `02629ac33259`) found 6 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270225160000_job_transfer_below_cost_whole_line.sql:298`, text sha256 `e051e2f85744d456` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 71330df18626)
- Finding 2 (HIGH) at `supabase/migrations/20270225160000_job_transfer_below_cost_whole_line.sql:215`, text sha256 `98649a0e735db722` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 71330df18626)
- Finding 3 (HIGH) at `supabase/migrations/20270225160000_job_transfer_below_cost_whole_line.sql:423`, text sha256 `fd4216074a0d0c98` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 71330df18626)
- Finding 4 (HIGH) at `supabase/migrations/20270225160000_job_transfer_below_cost_whole_line.sql:382`, text sha256 `1c7cf745428d65cc` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 71330df18626)
- Finding 5 (HIGH) at `supabase/migrations/20270225160000_job_transfer_below_cost_whole_line.sql:775`, text sha256 `7c71ed52feec47a6` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 71330df18626)
- Finding 6 (HIGH) at `supabase/migrations/20270225160000_job_transfer_below_cost_whole_line.sql:1098`, text sha256 `775dfd0879355bf8` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 71330df18626)

## 2026-11-22 — #2247 / #2283: a completed job's chemicals can't be changed

**Decision (Mason, 2026-11-22, in chat: "Refuse now, build later").** He first chose "Edit + stock follows" (with the spray record "Update it too"); the plan's challenge and its re-check found that design did not settle (lot numbers, lot amounts, legacy units, missing spray records, races with completion). So #2247 makes `save_job` refuse any change to a completed job's chemical lines (product, quantity, unit, grower-supplied), naming why, and the edit-with-stock-following feature becomes its own follow-up PR. The job screen already hid Save on completed jobs, so office work is unchanged. This replaces the "accepted as pre-existing" stock gap in the entry below.

## 2026-11-22 — #2247: a job stays editable until invoiced; invoices bill the payer saved on the job

**Decision (Mason, 2026-11-22, in chat, after Sol round 8 hit the stop rule).** Office staff must keep editing a spray job after the applicator marks it complete, so it does not lock at completion. "Lock it when rep or admin says it is posted": once a rep or admin creates its invoice, the job's chemicals, fields and billing split can't change until that invoice is voided. Create Invoice bills what is on the job at that moment, to the billing split saved on the job (the one the job screen shows); only a field with no saved split falls back to its Field Setup split, as the job screen does. The round-7 refusal of a grower-supplied line that took company stock is withdrawn (Sol round 8 found it could refuse a valid job). Accepted as pre-existing, pending a follow-up: editing a completed job's chemicals does not adjust the stock that completion already took, so stock can disagree with the invoice.

## 2026-11-22 — #2247: every field has a billing split; a job bills each owner the acres of their own fields

**Decision (Mason, 2026-11-22, in chat).** "in field setup we always have the billing split set per field ... the total acres of John field is all billed to him and the field that is 50/50 is split accordingly on those acres." For #2247, Create Invoice refuses and names any job field with no billing split instead of guessing a payer (live check: 0 of 5 fields lack one). Requiring a split when a field is created is a separate Field Setup follow-up.

## 2026-11-22 — #2247: spray-job invoice lines book today's product cost; the grower's $0 line stays editable

**Decision (Mason, 2026-11-22, "Today's product cost" and "Yes, same as custom lines").** For #2247, when a spray job becomes an invoice each chemical line books today's product cost per sold unit, as field-application invoices do (a job's saved cost can be per a different unit or $0; Sol rounds 3 and 4 flagged each choice in turn). A customer-supplied chemical stays a $0 information line with no product link; a priced edit to it in the invoice editor is accepted like any custom line (no restricted-use sales record, since CRX did not sell it). Sol round 5 on #2247 may run.
## 2026-11-23 — #2330: Mason owner-accepted 2 Sol finding(s) at `f497bf5e6801`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2330 at `f497bf5e6801` (base `de5387c0b4b6`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:982`, text sha256 `92250e5b4c870e33` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 463a87918bc1)
- Finding 2 (HIGH) at `src/pages/JobDetail.tsx:982`, text sha256 `87efb2b3d6fccdcd` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 463a87918bc1)

## 2026-11-23 — #2330: Mason owner-accepted 1 Sol finding(s) at `9f486882345f`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2330 at `9f486882345f` (base `e499bdbe9450`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/JobDetail.tsx:982`, text sha256 `e652920fc9ae23b3` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref b8cc463e916e)
## 2026-11-23 — #2339: Mason owner-accepted 1 Sol finding(s) at `72ad09a97efa`

**Decision (Mason, by chat reply, 2026-11-23).** Sol's review of PR #2339 at `72ad09a97efa` (base `d5a2696ab035`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270225170000_edit_delivery_unassign_driver.sql:163`, text sha256 `0b58c3bcd5704aec` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 916ef4a93319)

## 2026-11-22 — #2260: Mason owner-accepted 1 Sol finding(s) at `2986f407e617`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2260 at `2986f407e617` (base `47947bc95348`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224130000_split_save_refuses_blend_billed_job.sql:468`, text sha256 `32047052df1dc593` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 23b34b05e204)

## 2026-11-22 — #2260: Mason owner-accepted 1 Sol finding(s) at `4d163d2f76dd`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2260 at `4d163d2f76dd` (base `6aceb0747958`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224130000_split_save_refuses_blend_billed_job.sql:468`, text sha256 `b4e9fb8b4fb0cabc` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a468655881f9)

## 2026-11-22 — #2260: Mason owner-accepted 1 Sol finding(s) at `855ce0932fc2`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2260 at `855ce0932fc2` (base `9c77cd3a5d22`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270220100000_split_save_refuses_blend_billed_job.sql:468`, text sha256 `4a61b3259237e652` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref 85a503d1eaa9)

## 2026-11-22 — #2260: Mason owner-accepted 1 Sol finding(s) at `554e0478f5fa`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2260 at `554e0478f5fa` (base `a7785529318b`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270220100000_split_save_refuses_blend_billed_job.sql:468`, text sha256 `5e2a94a0171ff80b` (the wording stays with the proof, not here)
  Mason's reason: I acceot (ref eb5211ed82bb)

## 2026-11-22 — #2063: a job a blend ticket billed is not billed again by a split field invoice

**Decision (Mason, 2026-11-22: "Yes, accept all four" in the Lane A session; "Accept all four (Recommended)" in the bug-captain session).** (1) A blend-ticket invoice counts as billing its job from creation, drafts included, until it is voided, cancelled or deleted (the rule Transfer to Invoice and the blend invoice already use). (2) A refused split save names the blend ticket and its invoice number, never the amount, and says to void that invoice first or ask an admin. (3) Bills entered without choosing the job are not caught; accepted gap. (4) A split set whose invoices were all voided keeps holding its job, unchanged; a possible follow-up. Lane A builds #2063 (supersedes the issue note naming Taha). Sol round 1 narrowed (2): the message names only the invoice numbers the person may already open (a rep sees "an invoice you cannot open" for an admin's invoice, never a count); Sol round 3 dropped the ticket number (user-typed text) and the message now says to ask an admin to void or delete it (voiding is admin-only). Contract: `docs/plans/2026-11-22-job-double-bill-blend-CONTRACT.md`.

**Decision (Mason, 2026-11-22, in the bug-captain session: "Ship with today's rule (Recommended)"), on Sol round 2's one HIGH.** A draft whose blend-ticket link was set by hand through the general invoice save still blocks the job's split invoice: the same rule Transfer to Invoice and the blend-ticket invoice already use. It can only wrongly hold a job, never double-bill, and the refusal says to void the invoice or ask an admin. Closing that loose link in the general invoice save is follow-up #2254 (owner Taha, his invoice area).
## 2026-11-22 — #2242: Mason owner-accepted 2 Sol finding(s) at `89407911738d`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2242 at `89407911738d` (base `a7a12c782afc`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224120000_month_close_payments_received_recheck.sql:302`, text sha256 `59670961b0754f02` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref de195cfaecbc)
- Finding 2 (HIGH) at `supabase/migrations/20270224120000_month_close_payments_received_recheck.sql:420`, text sha256 `bd0b32c47999ddba` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref de195cfaecbc)

## 2026-11-22 — #2242: Mason owner-accepted 2 Sol finding(s) at `ee1201f695d0`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2242 at `ee1201f695d0` (base `a21539cca47c`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224120000_month_close_payments_received_recheck.sql:302`, text sha256 `fac90885cb488954` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 532bce79b230)
- Finding 2 (HIGH) at `supabase/migrations/20270224120000_month_close_payments_received_recheck.sql:420`, text sha256 `62b1a947d098fdc1` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 532bce79b230)

## 2026-11-22 — #2242: Mason owner-accepted 4 Sol finding(s) at `6e88570402f7`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2242 at `6e88570402f7` (base `9c77cd3a5d22`) found 4 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:225`, text sha256 `f4a1f06ce1ba3fd1` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 475344108573)
- Finding 2 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:301`, text sha256 `fb251f884cab2521` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 475344108573)
- Finding 3 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:342`, text sha256 `2b39642bfbd5683c` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 475344108573)
- Finding 4 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:420`, text sha256 `febe7dad3ff40142` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 475344108573)

## 2026-11-22 — #2242: Mason owner-accepted 3 Sol finding(s) at `45ea58992506`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2242 at `45ea58992506` (base `a7785529318b`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:225`, text sha256 `41e6f35169a9d380` (the wording stays with the proof, not here)
  Mason's reason: I accept the risk small (ref 2446394212b1)
- Finding 2 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:342`, text sha256 `c042e4fd26071826` (the wording stays with the proof, not here)
  Mason's reason: I accept the risk small (ref 2446394212b1)
- Finding 3 (HIGH) at `supabase/migrations/20270220110000_month_close_payments_received_recheck.sql:301`, text sha256 `1e38154081a33ee1` (the wording stays with the proof, not here)
  Mason's reason: I accept the risk small (ref 2446394212b1)

## 2026-11-22 — PR #2242: a retried close replays only the month's current close

**Decision (Mason, 2026-11-22, in the Lane B session):** "Refuse it". A retried close shows its saved receipt only if the month's current close is the one that retry made. If the month was reopened and closed again since, the retry is refused (`CLOSE_REOPENED_SINCE`) instead of showing the older, superseded totals; the screen asks the admin to check the month's status. Why: Sol round 7 showed an old retry could return a superseded receipt as success. The alternative was accepting that rare case.

## 2026-11-22 — PR #2242: a retried close is refused once the month was reopened

**Decision (Mason, 2026-11-22):** "Refuse and re-close (Recommended)" in the bug-captain session, and "Database refuses it" in the Lane B session. If a close went through but its reply was lost, and the month was reopened before that screen refreshed (for example from another tab), retrying the close no longer shows the old "Period closed" receipt: the database refuses it (`CLOSE_REOPENED_SINCE`), the month stays open, and the screen asks the admin to review and close again. Why: Sol rounds 5 and 6 showed that the old receipt could say "closed" while the month was open and still taking postings; a screen-only fix cannot see a reopen made elsewhere. The alternative was accepting that rare gap.

## 2026-11-22 — PR #2242: Month-End close re-check accepts an edit saved in the same instant as the click

**Decision (Mason, 2026-11-22, in the bug-captain session):** "A: accept the gap (Recommended)", confirmed in the Lane B session as "Yes, option A". The database close re-check (#2175) catches edits made while the admin reviews the month. An edit saved in the same instant as the Close click shows on the Month-End screen, not on the saved close receipt, the same as an edit made after the close. Why: Sol rounds 1, 3 and 4 kept finding writers that could land during the close itself (prepayment edits, invoice voids, delivery voids, commission payouts); blocking all of them would change other writers (some Taha's until 2026-12-15), and the table lock tried in round 3 could deadlock with an invoice void. PR #2242 removes that lock; no writer changes. This entry also opens Sol round 5 for PR #2242.

## 2026-11-22 — KI-129 / #2195: prepayment checks count as payments received

**Decision (Mason, 2026-11-22, relayed by the bug-sprint captain):** "yes should count as payment received". Month-End payments received counts each Prepayment Manager check in the month it was entered, at its current amount (all buckets of one check are one payment); Record Payment checks count in full (an overpayment's prepay credit is not added again); voided payments and deleted old-style payments do not count. A later edit or delete of a prepayment check changes that month's screen figure, never a closed month's saved close receipt. Made in migration `20270224120000_month_close_payments_received_recheck.sql` (live only once applied) with the #2175 close re-check (the 2026-11-21 entry below asked for both together).


## 2026-11-22 — #2240: Mason owner-accepted 2 Sol finding(s) at `54ce44b595c3`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2240 at `54ce44b595c3` (base `6aceb0747958`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/FieldSetup.tsx:609`, text sha256 `f3d5374444ac05ca` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 57355198d609)
- Finding 2 (HIGH) at `supabase/migrations/20270224110000_retire_per_acre_field_pricing.sql:48`, text sha256 `755eccadb5dcb531` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 57355198d609)

## 2026-11-22 — PR #2240: per-acre pricing screens ship with #2239

**Decision (Mason, in chat 2026-11-22, before Sol round 7 on PR #2240):** "Yes, it covers 2240". His "Yes, simplify" decision for #2239 also covers #2240. #2240 removes the Field Setup "Price Override ($/ac)" and "Pricing Note" boxes and the grower-share banners. It merges right after #2239, so no release is cut between the two.

## 2026-11-22 — #2239: Mason owner-accepted 2 Sol finding(s) at `77ebcbce17ae`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2239 at `77ebcbce17ae` (base `9c77cd3a5d22`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270219100000_retire_per_acre_field_pricing.sql:48`, text sha256 `186bf85a11f94915` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a440a2d5e289)
- Finding 2 (HIGH) at `supabase/migrations/20270219100000_retire_per_acre_field_pricing.sql:38`, text sha256 `36e6de0ebddd6969` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref a440a2d5e289)

## 2026-11-22 — #2239: Mason owner-accepted 1 Sol finding(s) at `edee8e99ff41`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2239 at `edee8e99ff41` (base `a7785529318b`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270219100000_retire_per_acre_field_pricing.sql:48`, text sha256 `27e1ec0e7015ca3a` (the wording stays with the proof, not here)
  Mason's reason: doesn’t apply to us (ref 021e0aa1ad04)

## 2026-11-22 — PR #2239: per-acre field pricing retired with two constraints only

**Decision (Mason, in chat 2026-11-22, after Sol gate round 3 on PR #2239):** "Yes, simplify". Per-acre field pricing was never used (live, read-only: 0 of 6 field billing splits and 0 of 3 invoice shares carry a per-acre price or note; 0 invoice lines carry per-acre wording). The migration adds the two CHECK constraints (`field_billing_defaults_no_per_acre_price`, `invoice_shares_no_per_acre_price`) and does not search invoice history for per-acre invoices. Line-by-line billing, percent splits between payers and quoted prices are unchanged.
## 2026-11-22 — #2264: Mason owner-accepted 1 Sol finding(s) at `11f3f026b9ef`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2264 at `11f3f026b9ef` (base `bdd733f9b071`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270224100000_f05_order_line_quantity_guard.sql:64`, text sha256 `e23b6d9637ecd6bd` (the wording stays with the proof, not here)
  Mason's reason: too small to effect buisness (ref d240b31a7419)

## 2026-11-22 — #2264: Mason owner-accepted 1 Sol finding(s) at `fdf75b56929b`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2264 at `fdf75b56929b` (base `f9750a8a4b66`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270218100000_f05_order_line_quantity_guard.sql:62` (the file's name when Sol reviewed it; since restamped to `20270224100000`), text sha256 `a0571bb37993f57e` (the wording stays with the proof, not here)
  Mason's reason: old double-booked orders get fixed by hand in F05b (ref cfb23a2ce43d)
## 2026-11-22 — PR #2226: staging merges never carry a Sol proof; skipped Sol findings never carry onto a newer base

**Final rule:** a feature branch that merges `origin/staging` always needs a new full Sol review; `--carry-forward` is only for `hotfix/` and `release/` branches merging `origin/main` (round 7 decision below). The earlier decisions are kept as history.

**Decision (Mason, in chat 2026-11-22, after Sol gate round 4: "Yes, full review").** *(Its first sentence was replaced by the round 7 decision.)* `--carry-forward` now works after merging `origin/staging` into a feature branch, as it already did after merging `origin/main`. A proof whose BLOCKER/HIGH findings Mason skipped (owner-accepted) never carries onto a newer base: once the branch merges its base again, it needs a full Sol review. This is stricter than before, when an owner-accepted main-bound proof could carry. Sol rounds 1-4 each found a new way the carried owner-accepted form could cover a defect that new base code had widened, so that path was removed rather than patched.

**Decision (Mason, in chat 2026-11-22, after Sol gate round 5: "Yes, free carry only").** A staging merge keeps an earlier Sol review only in the free case: the PR's files and staging's new files do not overlap and one side is notes only. Any other staging merge, including both sides adding to `DECISION_LOG.md`, gets a full Sol review. The focused collision check stays only for `hotfix/` and `release/` branches merging `main`.

**Decision (Mason, in chat 2026-11-22, after Sol gate round 6: "Keep 10-30 rule").** Sol round 6 pointed out that the merge gates can still accept a Sol review of an earlier commit after a staging merge that "free carry only" would send to a full review. That is the 2026-10-30 rule (a later commit that touches no Sol-list file needs no new Sol), and Mason kept it: a staging merge that touches no Sol-list file keeps the earlier review, like any other harmless later commit, and one that touches the list is still refused at merge. The round's other two findings were fixed: the credential check on a collision delta now reads removed lines that start with `--`, and any copied file refuses the carry.

**Decision (Mason, in chat 2026-11-22, after Sol gate round 7: "Yes, drop it").** Sol found a new HIGH in the staging carry in each of 7 rounds, so it is removed rather than patched again. A feature branch that merges `origin/staging` always needs a new full Sol review, and the gates refuse any proof carried onto a staging base, including one minted earlier. Mason's reason: everything on staging is fully reviewed again before it is released to the live app. The carry stays for `hotfix/` and `release/` branches merging `origin/main`, and its collision check now runs only when main's changes add lines and remove or edit none (a removed line may be a credential, and no pattern catches every format). This replaces the "free carry only" decision above.

**Decision (Mason, in chat 2026-11-22, after Sol gate round 8: "Fix #1, then I merge").** Round 8 found 4 HIGHs. #1 (an older carried proof that records no review kind could still count at a staging merge) is fixed: only a proof carried onto `origin/main` counts. Mason overrides the other three and merges this PR by hand, with no further Sol round: #3 (`.claude/hooks/pr-merge-guard.mjs:681`, an earlier proof still counts after a staging merge that touches no Sol-list file) is his round-6 "keep the 10-30 rule" decision; #2 (`.claude/hooks/codex-push-lib.mjs:1763`, how far a restamp or post-apply carry can stretch an older owner acceptance) and #4 (`scripts/write-codex-push-proof.mjs:3314`, a release-rules review reused by the live migration gate for a hotfix) are gaps in older gate features this PR did not add, left to their own follow-up. None is a money, stock or customer-data bug.

## 2026-11-22 — #2256: Mason owner-accepted 3 Sol finding(s) at `591e6a34de34`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2256 at `591e6a34de34` (base `9c77cd3a5d22`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/components/deliveries/ReceiptsToCheck.tsx:96`, text sha256 `8fa2f87a2f18aafb` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 1ba4939db9f5)
- Finding 2 (HIGH) at `src/pages/DeliveryDetail.tsx:1493`, text sha256 `e1351c2ce5dcdaec` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 1ba4939db9f5)
- Finding 3 (HIGH) at `src/pages/DeliveryDetail.tsx:1550`, text sha256 `cf5fc817743fe50a` (the wording stays with the proof, not here)
  Mason chose to leave it unfixed (plain reply, ref 56304b763489)

## 2026-11-22 — #2256: Mason owner-accepted 3 Sol finding(s) at `f218cd0a6cb3`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #2256 at `f218cd0a6cb3` (base `d069dc004e94`) found 3 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/DeliveryDetail.tsx:1493`, text sha256 `cc1e48c10a3de110` (the wording stays with the proof, not here)
  Mason's reason: I accept not big chance (ref b9bbd42731de)
- Finding 2 (HIGH) at `src/components/deliveries/ReceiptsToCheck.tsx:96`, text sha256 `7066242aa819f205` (the wording stays with the proof, not here)
  Mason's reason: I accept not big chance (ref b9bbd42731de)
- Finding 3 (HIGH) at `src/pages/DeliveryDetail.tsx:1562`, text sha256 `4e2720e2b1b9e457` (the wording stays with the proof, not here)
  Mason's reason: I accept not big chance (ref b9bbd42731de)

## 2026-11-22 — #1980: Mason owner-accepted 2 Sol finding(s) at `596e9a966c78`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #1980 at `596e9a966c78` (base `a7785529318b`) found 2 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `src/pages/QuoteBuilder.tsx:5788`, text sha256 `62289c837c8d5bff` (the wording stays with the proof, not here)
  Mason's reason: I accept it is small chance (ref cae96f3067fd)
- Finding 2 (HIGH) at `src/pages/QuoteBuilder.tsx:5436`, text sha256 `21fde77b4c797bc5` (the wording stays with the proof, not here)
  Mason's reason: I accept it is small chance (ref cae96f3067fd)

## 2026-11-22 — #1980: Mason approves Sol round 6 now that #1989 has landed

**Decision (Mason, in chat, 2026-11-22: "Yes, run Sol").** Sol round 5 on #1980 found that the Purchasing tab could count PO stock another booking had already claimed. On 2026-11-21 Mason chose to hold #1980 until #1989 (the booking line is the reservation) landed, rather than accept the finding. #1989 merged to staging on 2026-11-22 (`6e77a9e7a`), and #1980 now reads its coverage, late-PO, follow-up, unbacked-hold and Check data keys. Mason approved running Sol round 6 on #1980 at that state.

## 2026-11-21 — #1980: Mason chose to drop "restore keeps Timing/Confidence"

**Decision (Mason, in chat, 2026-11-21: "Yes and log for future work").** Sol round 3 on #1980 found that keeping each section's Timing and Confidence across a version restore or rewind (matched by section name) could give an old product a new section's Firm pick, or pair a current Firm pick with an older needed-by date. Mason chose to drop that change: a restore or rewind keeps its existing behavior and clears Timing and Confidence (blank never counts as Firm), and both restore prompts say so. A safe design (picks stored in each version snapshot) is logged in #1977 as future work. This entry names #1980 so Sol may run round 5 on it.

## 2026-11-19 — #1980: Mason owner-accepted 1 Sol finding(s) at `e2225f84faab`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1980 at `e2225f84faab` (base `5f87729d2685`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/components/inventory/PurchasingTab.tsx:250`, text sha256 `472a69929a17b261` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref e8d08e3a7329)
## 2026-11-22 — PR #2231 (#2193): Mason overrides Sol round 4's one HIGH; hand merge

**Decision (Mason, 2026-11-22, relayed by the bug captain: "A").** Sol round 4 (head `d86e4eefc`) left one HIGH: the MCP apply door runs the guard code from the main checkout, so the new prerequisite check protects that door only once the main checkout is updated past this PR. Override reason: the check is active once installed, and the modes-of-action load is applied only at release, after this PR lands; the script door (the normal path) carries the check itself. The race Sol raised in rounds 1-3 is fixed (in-transaction re-count under the ingredient lock). The skip tool cannot accept findings on gate files, and the agent merge guard needs a clean Sol on them, so Mason or Taha merges PR #2231 by hand; agents do not land it. Sol's MED/LOW findings are tracked in #2230.

## 2026-11-22 — #2193: hard block on the modes-of-action load until the live EPA batch fill has run

**Decision (Mason, 2026-11-22, relayed by the bug captain: "go with a").** This replaces the 2026-11-18 "no in-migration readiness check, release step only" rule for the live apply. The migration itself stays unchanged (already applied on staging). The live-apply tooling refuses `20270205150000_ingredient_modes_of_action_load` (any stamp) until at least **90 of its 123 list rows** match an active ingredient on live, by the load's own rule (CAS decides; a unique name counts when one side has no CAS), and shows the count when it refuses. The script door reads the live count before it transmits (an early refusal, fails closed) and, at Mason's choice ("Yes, real fix (A)", relayed by the bug captain, after a Sol skip proved impossible on guard files), counts again inside the apply transaction under the ingredient lock, so an ingredient retired in between still stops the load; the MCP door refuses this load outright. **Why 90:** live read 99 of 123 on 2026-11-22, after the 2026-11-21 EPA batch fill; before the fill the app had few ingredients; some list rows are salts or chemicals CRX does not stock, so 123 is not expected. Change the number only with Mason. Release step: `.claude/commands/ship.md` › Staging.

## 2026-11-22 — #1989: Mason owner-accepted 1 Sol finding(s) at `52212b29d85a`

**Decision (Mason, by chat reply, 2026-11-22).** Sol's review of PR #1989 at `52212b29d85a` (base `9f791a20dcb3`) found 1 BLOCKER/HIGH finding(s). Mason chose to leave each one unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270216110000_purchasing_plan_booking_reservations.sql:256`, text sha256 `2eba2d64c8ca47b1` (the wording stays with the proof, not here)
  Mason's reason: impossible numbers don't exist in real data (ref b001eb1cd7ba)

## 2026-11-22 — #1989: impossible stored values are skipped and flagged

**Decision (Mason, in chat, 2026-11-22: "Skip and flag them").** Sol round 10 on #1989 found three more HIGHs from the same mechanism (stored values that are not real: a booking dated at the database's minimum date, a NaN order quantity, a delivery scheduled at infinity). Asked the business trade-off, Mason chose: treat any quantity that is not a finite number, and any date outside 2000-2099, as bad data. The purchasing plan leaves only the bad piece out of the stock math, choosing the side that never buys short: a bad booking date counts as no date; a bad job date counts as today; a bad delivery is left out (the good ones still date the order); a bad hold expiry counts as no expiry; a bad stock, PO or draw value is not counted; a job with a bad line keeps its draw only up to its good lines. The record is listed under a new `check_data` list so someone fixes it. This replaces the round-9 rule that only skipped NaN and infinity.

## 2026-11-22 — 3 more Sol rounds approved for #1989 (to round 13)

**Decision (Mason, in chat, 2026-11-22: "i approve up to 3x more rounds").** Sol rounds 8 and 9 on #1989 each found HIGHs about stored values that are not real stock (a year-300000 PO date; NaN or infinite quantities and dates). Round 9's fix closes that class in one place: the allocator and its inputs ignore any non-finite quantity or date. This entry approves up to 3 more Sol rounds on #1989 beyond the earlier 3, so up to round 13; it waives no finding. If the same mechanism returns a BLOCKER or HIGH again, stop and put the business trade-off to Mason.

## 2026-11-22 — Up to 3 Sol rounds approved for #1989 (booking-reservations redesign)

**Decision (Mason, in chat, 2026-11-22: "Yes, approve Sol", then "approve up to 3 more sols").** #1989 was rebuilt from scratch to the 2026-11-21 redesign (the booking line is the reservation; contract `docs/plans/2026-11-21-booking-reservations-CONTRACT.md`), so it needs a fresh Sol review past the round-5 cap. This entry approves up to 3 more Sol rounds on #1989; it waives no finding.

## 2026-11-21 — #1989 redesign: the booking line is the reservation; Firm first; a late PO is cover, never a second buy

**Decision (Mason, in chat, 2026-11-21: "Yes, build it"; first build "Per product").** After Sol raised a new HIGH on "which hold belongs to which line and PO" in rounds 5, 6, 7 and on Nov 20, Mason redesigned #1989 from the start. In `get_purchasing_plan` the open booking LINE is the reservation and the plan never reads a counted booking's or active job's own hold rows. One allocation per product, worked out fresh on every read, gives coverage and buying: shelf, then POs by date; orders, jobs, manual holds and Firm lines first, then Likely, then Maybe. A late PO counts as cover (flagged) and adds no buy. A reservation lasts while the booking is open; a line 14 days past its need date is flagged for follow-up. Stale holds take shelf stock only and never buy. A draft Planned booking counts like a sent one. Contract: `docs/plans/2026-11-21-booking-reservations-CONTRACT.md` (v4, replaces `2026-11-18-purchasing-held-stock-CONTRACT.md`); migration `20270207140000`.
**Reverses:**
- 2026-11-18 "held stock always counts as spoken for" (decision "1"): a Maybe booking's stock may now go to a Firm need elsewhere; the Maybe line then shows *not covered* and is not bought for.
- 2026-11-18 "I agree cap it" (a draft booking's hold counted as must-buy, even for Maybe): a draft Planned booking now counts exactly like a sent one, by each line's own confidence and date.
- Buying for a need whose only PO lands after it (`20270127110000`, #1971/#1990): a late PO keeps its claim and the plan never buys twice for it, for orders, jobs, manual holds and bookings alike.
**Supersedes:** "2026-11-21 — #1989 rebuild: holds keep taking incoming stock (option B)" and "2026-11-19 — holds take incoming stock first" (the draw guess of that entry stays).

## 2026-11-21 — #1989 rebuild: holds keep taking incoming stock (option B); Mason takes #1989 back from Taha

**Decision (Mason, in chat, 2026-11-21: "option B").** Sol's Nov 20 review of #1989 raised four HIGHs on the hold and PO-claim logic, so the round-cap rule put the trade-off to Mason: (A) holds count only stock on the shelf, or (B) keep "holds take incoming stock first" (2026-11-19) and fix the HIGHs inside it. He chose B. The rebuild on #1990's body: a hold claims only PO stock arriving by its own expiry (earliest-expiring first); a Maybe, Likely, unset or undated line's claimed part keeps its own class and date and only reserves its PO stock; a hold whose source is gone, closed or converted, or beside a set-aside line, or a job hold on an unconvertible line, reserves shelf stock only and never buys. Mason started this session on 2026-11-21 to fix and land #1989, taking it back from the 2026-11-19 handover to Taha. Contract: `docs/plans/2026-11-18-purchasing-held-stock-CONTRACT.md` rules 9-11.

## 2026-11-19 — #1989: Mason owner-accepted 1 Sol finding(s) at `eb7dc3196550`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1989 at `eb7dc3196550` (base `b81667dddc5b`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270128150000_purchasing_plan_held_stock_never_free.sql:357`, text sha256 `26b59541609dbae7` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref afd784259870)

## 2026-11-19 — Purchasing plan: the safe draw guess, and holds take incoming stock first (#1989)

**Decision (Mason, in chat, 2026-11-19), after Sol round 5 on PR #1989** (third round in a row with a HIGH on draw allocation, so the business trade-off was put to him). (1) "Safe guess": draws keep the `20270127110000` least-sure, latest-first rule; matching each order to the line it names is dropped. Accepted cost: the plan may suggest buying for a Firm line an order already drew. (2) "Holds claim POs first": the part of a hold not on the shelf takes incoming purchase-order stock first, on each PO's date, as the hold does on receipt.
**Supersedes:** the "order draws follow the line the order names" entry below.

## 2026-11-19 — Sol round 5 approved for PR #1989 (purchasing plan held stock)

**Decision (Mason, in chat, 2026-11-19: "ok round 5").** A fifth Sol round may run on PR #1989 after the round-4 fixes (draw order matching `draw_down_quote` exactly; a named line's excess shown as over-drawn). If round 5 raises another BLOCKER or HIGH on the draw-allocation mechanism, stop patching and put the business trade-off to Mason (AGENTS.md, Operating Contract).

## 2026-11-19 — Purchasing plan: order draws follow the line the order names, else document order (#1989)

**Decision (Mason, in chat, 2026-11-19: "a"), after Sol round 3 on PR #1989.** `get_purchasing_plan` takes an order draw off the booking line its order line names (`order_items.quote_item_id`, as `draw_down_quote` stamps it), and any draw left over off the lines top-down in document order, the way the writer itself takes it. Chosen over "earliest-needed first" (Taha's review): going by date could erase a Firm line the order never drew and suggest buying nothing.
**Supersedes:** the "earliest-needed lines first" draw order in the entry below. `_sync_planned_holds` still goes by date; that mismatch predates this PR and is a follow-up.

## 2026-11-18 — Purchasing plan: holds that count today are capped at the shelf; unknown draws come off the earliest lines (#1989)

**Decision (Mason, in chat, 2026-11-18: "I agree cap it"), after Taha's review of PR #1989.** In `get_purchasing_plan`, a manual hold or a crop-program hold that does not cover its booking's own line (for example a draft booking's) counts today only up to the stock on the shelf; the rest of a crop-program hold counts at its booking's need date, the same way a sent booking's line does, so a hold never makes the plan say "order now" for stock nobody needs yet. Also from Taha's review: a draw whose section is unknown (an order's) now comes off the earliest-needed lines first, matching how `_sync_planned_holds` consumes draws.
**Supersedes:** the "least-sure first, latest first" draw order of `20270127110000` (#1971), and the "still counts today as before" wording for uncovered holds in the entry below.

## 2026-11-18 — Purchasing plan: held stock always counts as spoken for (reverses rule 2 of the #1971 entry below)

**Decision (Mason, in chat, 2026-11-18: "1").** After Sol round 2 on PR #1980 found that stock held for a Maybe booking read as free, Mason chose: held stock is always spoken for in `get_purchasing_plan`, whatever the booking's confidence, but a hold never makes the plan buy on its own. A hold covering its booking's (or job's) own lines counts today only up to the stock on the shelf left after other holds, backing Firm lines first; the unbacked part stays as the booking line with its own date and confidence (a Maybe line stays shown only).
**Supersedes:** rule (2) of "2026-11-18 — Purchasing plan: no 'expedite a later PO' alternative; a Maybe booking's held stock follows its confidence". Rule (1) stands.
## 2026-11-22 — PR #2248 (KI-144): one vendor name = one vendor

**Decision (Mason, relayed from his conversation with the bugs-triage session, 2026-11-22: "go with a"):** a purchase order keeps the vendor name it was written with ("Keep original name", earlier the same day), and a vendor may not be created, renamed or restored to a name already printed on another vendor's purchase orders; the app refuses it and suggests a slightly different name (for example "Acme Ag LLC"). Raised after Sol round 3 reached the AGENTS.md mechanism cap on vendor-name reuse.

## 2026-11-22 — A purchase order keeps its original vendor name after a rename (KI-144)

**Decision (Mason, relayed by the Lane E bug captain 2026-11-22):** "Keep original name." Renaming a vendor does not change the name on its old purchase orders; reports and bill checks find those POs by the vendor's id.

**Why:** a PO is a document sent to a vendor; its printed name is history. Until now the PO stored only the name, so after a rename the vendor-bill check (and some reports) no longer matched the vendor's own old POs.

**What this implies:** `purchase_orders.vendor_id` links each PO to its vendor (set by the server from the vendor name when the PO is written; never by the screen). A vendor bill on a linked PO must come from that vendor. POs whose name matches no single active vendor stay unlinked and keep the old name check; linking the 3 live ones is still To-Do decision 23.

## 2026-11-22 — #2197: sales reps may reactivate an inactive customer from its page

**Decision (Mason, 2026-11-22, relayed by the bug captain: "Yes, reps too").** The customer page's Reactivate button shows for admins and sales reps, matching what the database already allows (`customers_update` policy: admin or sales rep) and the #2048 refusal text ("An admin or sales rep must reactivate"). Screen-only change; the database rule is unchanged. Drivers and applicators still get no button and are refused by the database.
## 2026-11-22 — PR #2244 (KI-197): stale-screen PO cost check covers cost and product only (accepted risk)

**Decision (Mason, relayed from his conversation with the bugs-triage session, 2026-11-22: "go with B"):** a purchase-order cost correction is refused when the line's cost or product changed after the screen loaded it. A PO vendor change or a product unit change in that window is NOT checked: an accepted risk, since only admins correct costs. Raised after Sol round 3 reached the AGENTS.md mechanism cap.

## 2026-11-22 — A PO cost correction is judged against what arrived (KI-151)

**Decision (Mason, relayed by the Lane E bug captain 2026-11-22):** "if cost is edited it needs edited if only receive 8 of 10 should show owing 2. if edited quantity to 8 and we receive 8 then we shouldn't show anymore coming". Cost corrections on a purchase order are judged against what actually arrived, not what was ordered.

**Why:** since KI-143, vendor bills are already limited by what arrived (capped at the ordered total; the ordered total before anything arrives). The cost-correction check still used the ordered total, so a received line could be cut below what was billed for it.

**Follow-up decision (Mason, 2026-11-22, in the Lane E session, "Yes, that rule"):** a cost cut is refused only when that cut itself puts the bills over the line. A bill already over what arrived (for example billed in full up front, goods still coming) does not block a correction.

**What this implies:** a cost cut is refused when it moves the PO's active vendor bills from within 5% to more than 5% over what arrived (like the bill check, capped at the ordered total; the ordered total before anything arrives). Separately, as before KI-151, no cut may leave the bills more than 5% over the ordered total, even when a bill was already confirmed over it (Sol round 2, 2026-11-22: else a $110 bill on a $100 order lets the order be cut to $0). Owed and still-coming quantities are unchanged: receiving 8 of 10 still shows 2 coming, and a line whose ordered quantity matches what arrived shows nothing coming. Raising a cost is never refused.

## 2026-11-22 — PR #2199: Mason overrides Sol round 6; "yes with a reason" is enough

**Decision (Mason, in chat 2026-11-22, after Sol gate round 6 left 2 HIGH findings on the skip mechanism itself):** "then we will override SOL if we need to I don't want over complicated codes to type I want it to explicitly ask if I accept the risk and I say yes with reason and that's good enough". The skip request now asks plainly whether he accepts the risk of leaving the findings unfixed; `yes` and a reason is enough, and the reason is logged. Round 6's two findings (`.claude/hooks/sol-accept-lib.mjs:233`, `scripts/owner-accept-sol-finding.mjs:107`) are left unfixed as his business call: both concern how far a skip he gave can stretch, not money, stock, customer data or logins. This PR changes gate files, so the agent merge guard still requires a clean Sol; Mason or Taha merges it by hand.

## 2026-11-22 — Sol round 5 on PR #2199: keep the skip simple

**Decision (Mason, in chat 2026-11-21, after Sol gate round 4):** "i want to make sure we dont overcomplicate or overbuild this". The bug/judgment labels from round 3 are removed. He may skip any Sol finding he disagrees with: a business call, or a bug or gap so small or impractical it will never affect the business. The agent says plainly when a finding is a real money, stock, data or security bug. A skip counts only for the PR it was given for. Round 5 reviews that simpler design (entry below).

## 2026-11-21 — Mason skips review findings in plain words, no codes

**Decision (Mason, 2026-11-21; PR #2199).** "I need to just be able to tell it I don't want that." Typing `accept <code> <reason>` once per Sol finding was too slow (nine codes on one release). Now one request lists every finding and he answers once: `skip` (all) or `skip 1 3` (only those), with no code and no reason. `ok`, `yes`, `move on` and `merge it` skip nothing, because they too often mean "go on" or "merge after fixing" (Sol plan review). He may skip any Sol finding he disagrees with: a business call, or a bug or gap so small or impractical it will never affect the business (Mason, 2026-11-21, after Sol gate round 4: "i want to make sure we dont overcomplicate or overbuild this"). The agent must say plainly when a finding is a real money, stock, data or security bug. A skip counts only for the PR it was given for. A plain-words decline for Luna, Astra, Codex and gauntlet findings was dropped from this change after the Sol gate review. Unchanged: PRs that change gate or approval files still cannot skip Sol findings; migration approvals; every check and merge gate. Plan: `docs/plans/2026-11-21-owner-decline-findings-PLAN.md`.
## 2026-11-22 — Mason's release pass removed (supersedes the 2026-11-20 release-pass decision)

**Decision (Mason, in chat, 2026-11-22: "Take it out").** Sol found 6 BLOCKER/HIGH in the release pass on release #2189 and 5 new ones in round 2 on the fixes, all in the same mechanism (the AGENTS.md three-round stop). Mason chose to remove the pass rather than keep patching. Taha or Mason again merges the release, hotfixes and the back-merge, and live applies wait for Taha's `Ready to merge:` comment. Kept from 2026-11-20: the plain `yes` (24 hours, surviving head moves) for a destructive migration, and a destructive migration may merge into `staging`. The unpushed fix branch `claude/release-pass-sol-fixes` is superseded and not landed. Rollout: a session on a checkout from before this change still has the pass code, so no agent acts on `ship the release` / `go live #<n>` from now on, whatever its checkout says, and Mason will not send them (Mason confirmed in chat, 2026-11-22: "Yes, I agree"). Checked 2026-11-22: no recorded pass exists in any CRX checkout or worktree on Mason's computer.
## 2026-11-22 — #2185: Mason owner-accepted 3 Sol finding(s) at `6e92876aa47e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-22).** Sol's review of PR #2185 at `6e92876aa47e` (base `104ea5afe5bc`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/components/products/ProductVendorsSection.tsx:221`, text sha256 `bbbd0728aecafee1` (the wording stays with the proof, not here)
  Mason's reason: can’t hapone (ref b4db10190568)
- Finding 2 (HIGH) at `src/pages/ProductDetail.tsx:441`, text sha256 `1e972ef0cb7168f8` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref f0d1b4bfc761)
- Finding 3 (HIGH) at `src/components/products/ProductVendorsSection.tsx:227`, text sha256 `7e85905a56efea6d` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref 4096755d03d7)

## 2026-11-22 — #2185: Mason re-confirmed the vendor-change block and the accepted two-admins case

**Decision (Mason, 2026-11-22, "Yes, re-confirm").** For #2185, vendor changes on the product page stay off while the Product has unsaved edits, or is saving or loading, and a vendor change re-reads the whole Product (the 2026-11-21 decision). The two-admins case accepted on 2026-11-21 (two admins changing the same product's preferred vendor within seconds, so a copy keeps the older vendor) stays accepted as a business non-issue.

## 2026-11-21 — #2185: Mason owner-accepted 1 Sol finding(s) at `d66cf2bff2ed`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2185 at `d66cf2bff2ed` (base `f08df8ad6407`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/components/products/ProductVendorsSection.tsx:221`, text sha256 `f5320b8720eb0a44` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref 48c944edbcb7)

## 2026-11-21 — #2185: a vendor change re-reads the product; vendor changes wait for unsaved Product edits

**Decision (Mason, 2026-11-21, "Yes, block").** On the product page, vendor changes are off while the Product has unsaved edits, or is saving or loading ("Save or discard your Product changes before changing vendors."). After any vendor link, the page re-reads the whole Product instead of copying a vendor name from the Vendors section, and keeps Save, New product and Add a size off until that read lands; a failed read locks editing until Reload Product succeeds. This replaces patching the vendor name in place, which produced a new race in each of three review rounds (KI-170).
## 2026-11-21 — Quote-to-invoice audit answers: booking salesperson, shared-field pricing, sent-version cutoff, applied acres

**Decision (Mason, in chat, 2026-11-21, To-Do decisions 30-33 from the [2026-11-21 audit verification](../audits/2026-11-21-quote-to-invoice-audit-verification.md)):**
(30, "booking salesperson") an order converted from a booking takes the booking's salesperson; only the conversion functions set it, and a rep still cannot name another salesperson by hand.
(31, "I agree") on a shared-field job the grower who owns the booked quote pays the booked price (falling back to their own eligible quote or tier when it cannot be used); each other grower pays their own eligible sent quote or, with none, their tier price; a manual job-line price wins; conflicting eligible prices for one grower and product are refused.
(32, "I agree") earlier field work bills the latest quote version **sent** on or before the application date (clarifies the earlier "written on or before" wording; matches #1966).
(33, "yes always bill if actual sprayed acres") a finished job always bills, splits payer shares and takes stock for the acres actually sprayed, not the planned acres.
**Why:** the commission and booking already belong to the booking's rep; each grower should pay the price they were quoted; and customers pay for what was applied.
**What this forbids/implies:** KI-191, KI-198, KI-185 and #2075 are built to these rules; Transfer, office auto-draft and Split Billing must agree.
## 2026-11-22 — F05: two open loads holding the same units: neither completes until the office cancels one

The staging audit (2026-11-21) found one order line scheduled past what was ordered, so 2 ordered ended 3 delivered. The fix (`20270224100000_f05_order_line_quantity_guard.sql`, first drafted as `20270218100000`) refuses any write that would put delivered + open loads past what was ordered.

**Decision (Mason, in chat, 2026-11-22: "yes"):** where two open loads already hold the same units from before the fix, completing either in a way that would deliver more than was ordered is refused until the office cancels or reduces the extra load (a partial completion that still fits with the other open load is allowed). The driver is told to call the office; stock never moves twice. Rejected: first load to complete wins (the second driver finds out only at the farm).

**Follow-up decision (Mason, in chat, 2026-11-22: "drop it"):** the refusal only tells the driver to call the office; no "complete the extra load with 0 delivered" tip (the delivery screens refuse an all-zero completion, Sol r2). A leftover double-booked line the office cannot cancel because a return is logged stays blocked until the F05b cleanup fixes it by hand; before the live apply, count those lines and fix each one. Rejected: letting the office cancel an undelivered load despite a return on the line (changes the return rule; bigger and riskier). Superseded: Mason's earlier "Reword the hint" (record 0 only if the extra load never went out).

## 2026-11-21 — #2165: Mason owner-accepted 1 Sol finding(s) at `2c95807df876`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2165 at `2c95807df876` (base `1b127b005e8b`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/pages/Deliveries.tsx:902`, text sha256 `2c0b6c5b7684ea0d` (the wording stays with the proof, not here)
  Mason's reason: cant happen (ref 168e652b8a1d)

## 2026-11-21 — #2165 (#2018): a delivery with no site goes to the farm's shipping address, else billing

Sol round 6 found Field Mode and the office Navigate button used the billing address while the printed load sheet and slip used shipping first.

**Decision (Mason, in chat, 2026-11-21: "Shipping first"):** every screen sends a no-site delivery to the shipping address, else billing; the office choice now reads "Use farm address (shipping, else billing)".

## 2026-11-21 — #2165 (#2018): Mason approved Sol round 5 on the driver screens

**Decision (Mason, in chat, 2026-11-21: "Yes, run round 5").** Sol rounds 1-4 on #2165 each found a different screen-side problem, and each was fixed: address typing, a missing delivery site falling back to the farm's default address, a missing stop site, and a role refresh resetting entered quantities. Round 3 also raised the drivers' whole-row farm read; Mason accepted that for one release ("Yes, accept it"), the same as on #2161, and #2162 removes it. Smaller items are deferred to #2167. This entry names #2165 so Sol may run round 5 on it.

## 2026-11-21 — #2187: Mason owner-accepted 1 Sol finding(s) at `4e4e44138acc`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2187 at `4e4e44138acc` (base `f3e880f9710f`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270207120000_driver_farm_billing_address.sql:58`, text sha256 `d32afb9a280e90a6` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref 2fb67adff345)

## 2026-11-21 — #2187: Mason owner-accepted 1 Sol finding(s) at `933aa4fe39a5`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2187 at `933aa4fe39a5` (base `f08df8ad6407`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270207120000_driver_farm_billing_address.sql:58`, text sha256 `deb6f2a254b48882` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref 76f65aa0c473)

## 2026-11-21 — #2151: Mason owner-accepted 1 Sol finding(s) at `1be1755e1188`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2151 at `1be1755e1188` (base `9abe45d4bc5f`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/lib/editJobs.ts:43`, text sha256 `a253254446bb089f` (the wording stays with the proof, not here)
  Mason's reason: logged isseu (ref 3bcb8445e850)

## 2026-11-21 — #2151 (job screens through edit_jobs, #1979 PR B) may have Sol round 17

**Decision (Mason, in chat, 2026-11-21: "Yes, allow round 17").**
PR #2151 may have one more Sol review, round 17, because merging newer staging work into the branch made a
new version that round 16's sign-off does not cover. Its own code did not change after round 16.

## 2026-11-21 — #2151: Mason owner-accepted 1 Sol finding(s) at `2e3a5b5e4ac0`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2151 at `2e3a5b5e4ac0` (base `dac995aac792`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/lib/editJobs.ts:42`, text sha256 `a4571e5195c8fa0d` (the wording stays with the proof, not here)
  Mason's reason: can’t happen (ref b25f05e9d3b8)

## 2026-11-21 — #2151 (job screens through edit_jobs, #1979 PR B): every job edit saves fresh

**Decision (Mason, in chat, 2026-11-21: "Save fresh every click").**
On PR #2151, every job-screen click that calls `edit_jobs` (Mass Edit, batch assign, bulk Cancel/Delete,
Cancel on a job, and the crew/loader part of a job Save) sends a new request key. A second click never
replays the answer to an earlier attempt; it re-sends the edit as it stands now. A notes-only job Save uses
`save_job` alone and is not affected.
**What it does:** `editJobs()` mints a new idempotency key per call instead of keeping one across retries.
Re-sending sets the same values again. A cancel or delete already done is skipped and shown as "already
cancelled"/"already deleted". One accepted edge: if the reply to a combined field edit + cancel is lost
and the user clicks again, the field values are written again on the now-cancelled job (same values, so
no change in meaning). Every other gate is unchanged.

## 2026-11-21 — #2151 (job screens through edit_jobs, #1979 PR B) may have Sol rounds 11 to 16

**Decision (Mason, in chat, 2026-11-21: "Yes", answering "Allow Sol review rounds 11 to 16 on PR B (#2151)?").**
PR #2151 may have its Sol review in rounds 11 through 16. Its branch also carries #2047's commits, whose ten
rounds count toward its total.
**What it does:** lifts the round cap for #2151 only, up to round 16; the stop rule (the same BLOCKER/HIGH
surviving two fix rounds goes back to Mason) and every other gate are unchanged.
## 2026-11-21 — #2149: Mason owner-accepted 1 Sol finding(s) at `a8f491084ae1`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2149 at `a8f491084ae1` (base `dac995aac792`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270206110000_pnl_commission_share_billed.sql:165`, text sha256 `5de59fdaf2969068` (the wording stays with the proof, not here)
  Mason's reason: only admins edit order totals and they can already edit commissions (ref 0af543254509)

## 2026-11-21 — #2149 (KI-125): returns do not take commission back in the profit reports yet

**Decision (Mason, in session, 2026-11-21: "Yes ship without, log as a follow up task").** Sol round 5 on #2149 found two
new HIGHs in the return clawback (tax and discounts on return credits; billing above the booked total absorbing a
return), the fourth round in a row with a new HIGH in the same calculation. #2149 ships with commission matched to the
share billed and no return clawback; the clawback is KI-184.
**Why:** no live credit memo exists, so no figure changes today; doing it right means reading credit memos (invoice
records, Taha's area until 2026-12-15).
**What this forbids/implies:** the 2026-08-09 / 2026-11-13 rule that a return takes commission back still stands; KI-184
carries it.

## 2026-11-21 — #2149 (KI-125): month close keeps saving the figures current at the click; payments received split out

**Decision (Mason, in session, 2026-11-21: "Accept, follow-up later").** After Sol round 4 on #2149, Mason accepted that Month-End Close closes the period with its receipt figures (invoice, order, delivery and payment counts and totals; no commission figure) as they stand when Close is clicked (the period row keeps the closed state; the figures are returned to the screen and kept only in the 24-hour retry record), and does not re-check what the admin reviewed on screen (true of every close figure before #2149). A follow-up adds a "figures changed since you reviewed" check to the whole close. Sol reviews of #2149 may continue past round 4 for the remaining fixes.
**Why:** the gap predates #2149 and closing it changes the close call itself; it is not part of the commission fix.
**What this forbids/implies:** #2149 does not change the close call. KI-129's payments-received part stays open (it needs a rule for prepayment checks, which can be edited or deleted later); its follow-up must include the close re-check.
## 2026-11-21 — #1985: Mason owner-accepted 4 Sol finding(s) at `d549921a5aaf`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #1985 at `d549921a5aaf` (base `6a6462d4c469`) found 4 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270205150000_ingredient_modes_of_action_load.sql:49`, text sha256 `eb47212d17b069a5` (the wording stays with the proof, not here)
  Mason's reason: cnat happen (ref ba3bbf98566a)
- Finding 2 (HIGH) at `supabase/migrations/20270205150000_ingredient_modes_of_action_load.sql:247`, text sha256 `25af93926cbb1dbc` (the wording stays with the proof, not here)
  Mason's reason: cant happen (ref c5d81d8a7658)
- Finding 3 (HIGH) at `supabase/migrations/20270205150000_ingredient_modes_of_action_load.sql:241`, text sha256 `a2e074c5182807ca` (the wording stays with the proof, not here)
  Mason's reason: cnat happen (ref 9ae6f1d73ffe)
- Finding 4 (HIGH) at `supabase/migrations/20270205150000_ingredient_modes_of_action_load.sql:39`, text sha256 `6dcc56be7c42e0c7` (the wording stays with the proof, not here)
  Mason's reason: cant happen (ref 74f3d6cd886c)

## 2026-11-21 — #1985: Mason owner-accepted 4 Sol finding(s) at `5890f0710c43`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #1985 at `5890f0710c43` (base `81cb83cfbb6f`) found 4 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270204150000_ingredient_modes_of_action_load.sql:269`, text sha256 `b039aacf846a6f46` (the wording stays with the proof, not here)
  Mason's reason: can't happen (ref c3a91922c1ef)
- Finding 2 (HIGH) at `supabase/migrations/20270204150000_ingredient_modes_of_action_load.sql:247`, text sha256 `30341a49d911c184` (the wording stays with the proof, not here)
  Mason's reason: can't happen (ref 10f7452111d3)
- Finding 3 (HIGH) at `supabase/migrations/20270204150000_ingredient_modes_of_action_load.sql:249`, text sha256 `16628448d62df8bd` (the wording stays with the proof, not here)
  Mason's reason: can't happne (ref 1afa7d265b26)
- Finding 4 (HIGH) at `supabase/migrations/20270204150000_ingredient_modes_of_action_load.sql:39`, text sha256 `fe45418c382cf162` (the wording stays with the proof, not here)
  Mason's reason: can't happen (ref f2cb146c2a39)

## 2026-11-21 — #1985: Mason owner-accepted 2 Sol finding(s) at `f8987ca2e979`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #1985 at `f8987ca2e979` (base `2bc2eea77328`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270204150000_ingredient_modes_of_action_load.sql:247`, text sha256 `fbe322c2fc7e4cc5` (the wording stays with the proof, not here)
  Mason's reason: no salt kinks exist on live (ref dd4f62495a11)
- Finding 2 (HIGH) at `supabase/migrations/20270204150000_ingredient_modes_of_action_load.sql:269`, text sha256 `9179f1b7e3910d5e` (the wording stays with the proof, not here)
  Mason's reason: this can't happen (ref e739bb58e077)
## 2026-11-21 — #2142: Mason owner-accepted 1 Sol finding(s) at `2d2d74cbf2bb`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2142 at `2d2d74cbf2bb` (base `81cb83cfbb6f`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270205100000_field_app_refuses_payer_change.sql:223`, text sha256 `e5366b8e2723b1c1` (the wording stays with the proof, not here)
  Mason's reason: this can't happen (ref 7b827def922e)

## 2026-11-21 — #2058/#2142: a field-application invoice refuses a save that changes which farm it bills

**Decision (Mason, in chat via the issue-triage session, 2026-11-21: "refuse the save and warn explain probvlem"; and directly: "refuse save but explain issue so they know and it just doestn say error cant save").** When a standalone field-application invoice is edited so its fields now belong to another farm, or to several farms, Save is refused and nothing changes. The screen shows a plain sentence: which farm(s) the fields now bill, which farm the invoice bills, and what to do (put the original fields back, or have an admin delete or void this one first and then make a new invoice; a job-made invoice is re-invoiced from its job). A refusal may reveal to a rep whether another rep's draft bills that farm or came from a job; Mason accepted that (2026-11-21, #2163) because any rep may already edit any draft field-application invoice.
**Why:** the first design moved the draft automatically (cancel it, make a new one for the new farm). Sol found new HIGH findings from that move in two rounds (copied PO, notes and negotiated prices; another rep's draft cancelled; stale Void on a new group; the screen losing the new draft), so the stop rule applied and Mason chose the simpler refusal.
**What this changes:** `_save_field_app_invoice_impl_20260714` via `20270205100000_field_app_refuses_payer_change.sql`; `src/pages/FieldApplicationInvoice.tsx` shows the sentence. Grouped invoices, new invoices and same-farm edits are unchanged.
## 2026-11-21 — #2161: Mason owner-accepted 1 Sol finding(s) at `203179d85e5e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2161 at `203179d85e5e` (base `0ac30a2fc832`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270204120000_driver_available_deliveries.sql:104`, text sha256 `a1b0076aa39eebbc` (the wording stays with the proof, not here)
  Mason's reason: will fix in later round (ref 734dc1536279)

## 2026-11-21 — #2161 (#2018): Mason chose to fix Sol round 4's two driver-access findings

**Decision (Mason, in chat, 2026-11-21: "Fix them first").** Sol round 4 on the #2018 branch found that a driver who takes a delivery can read that farm's credit limit, prepay balance, payment terms and notes, and can edit their delivery's fields (such as the quick-delivery flag) straight through the table. Mason chose fixes over owner-accepts, and decided: drivers may see a farm's name, phone, email and delivery address (shipping, else billing) for every farm, never the financial fields; drivers keep every app action they have today, with only the direct table edit removed; and it goes live in two steps (release 1: edit lock, safe farm lookup, screens; release 2: drivers' whole-row customer read removed). This entry names #2161 so Sol may run round 5 on it.

## 2026-11-21 — #2047: Mason owner-accepted 5 Sol finding(s) at `9e22ac2b7e44`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2047 at `9e22ac2b7e44` (base `c1088f15be0c`) found 5 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270203110000_job_writes_through_rpcs.sql:132`, text sha256 `1485baf82f399e31` (the wording stays with the proof, not here)
  Mason's reason: this case cannot hapen (ref 72369a6c3778)
- Finding 2 (HIGH) at `supabase/migrations/20270203110000_job_writes_through_rpcs.sql:181`, text sha256 `ab06033c80e17433` (the wording stays with the proof, not here)
  Mason's reason: this cant hapen (ref c1c3a0118191)
- Finding 3 (HIGH) at `supabase/migrations/20270203110000_job_writes_through_rpcs.sql:182`, text sha256 `0b132d68996bcf1c` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref 81a4b26c426c)
- Finding 4 (HIGH) at `supabase/migrations/20270203110000_job_writes_through_rpcs.sql:27`, text sha256 `5fd44f4829bcbf94` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref bd7b1fb0c469)
- Finding 5 (HIGH) at `supabase/migrations/20270203110000_job_writes_through_rpcs.sql:153`, text sha256 `1e39d9aefc0b6c02` (the wording stays with the proof, not here)
  Mason's reason: this cannt happen (ref fe132c96fe3c)

## 2026-11-21 — #1985: Sol rounds 7 to 10 for the MOA-1 group load

**Decision (Mason, in chat, 2026-11-21: "i allow up to 10 rounds").** PR #1985 may have Sol rounds 7, 8, 9 and 10. The live EPA batch fill ran on 2026-11-21 (live: 97 active ingredients, all with a CAS, 0 salt links, 0 group rows), so the branch now merges staging and restamps the load to 20270204150000. The load SQL is unchanged since round 4.

## 2026-11-21 — #1985: Sol round 6 for the MOA-1 group load

**Decision (Mason, in chat, 2026-11-21: "Yes, allow round 6").** PR #1985 may have Sol round 6 (the round ledger's next round; Mason first answered "Allow round 5 now", then confirmed round 6 once the count was corrected). This restates the 2026-11-19 entry below for today's round. It still merges into staging only after the live EPA batch fill has run.

## 2026-11-19 — #1985: two more Sol rounds for the MOA-1 group load

**Decision (Mason, 2026-11-19, in chat).** PR #1985 may have up to two more Sol rounds (rounds 5 and 6). Since round 4 the load's SQL is unchanged: the branch only merged staging and re-dated the migration file. The load stays as built: the CAS number decides the match, the name counts only when the list row or the ingredient has no CAS and exactly one active ingredient has that name, and there is no in-migration readiness check (Mason, 2026-11-18). It merges into staging only after release PR #1990 is in main and the live EPA batch fill has run.

## 2026-11-18 — #1985: Mason owner-accepted 2 Sol finding(s) at `9f609cefac7e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1985 at `9f609cefac7e` (base `5f87729d2685`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127140000_ingredient_modes_of_action_load.sql:247`, text sha256 `061069a84227d39e` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref f7878916e856)
- Finding 2 (HIGH) at `supabase/migrations/20270127140000_ingredient_modes_of_action_load.sql:269`, text sha256 `d62604642a3ee0ed` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our busines (ref 804bd04476c3)

## 2026-11-21 — #2047 (edit_jobs): Sol round 9 decisions

**Decision (Mason, in chat, 2026-11-21, answering Sol round 9).** (1) The shared retry-code table lets a known PO-screen
code be used first by another action: "Accept, log PO fix" (KI-182). (2) A live invoice on a deleted blend ticket now
counts as billed: "Fix it". (3) An invoice saved in the same second as a bulk job edit: "Accept, log for Taha" (KI-181).
The billed-job check had drawn HIGHs in three rounds, so it stops here; Mason owner-accepts findings (1) and (3).

## 2026-11-21 — #2047 (edit_jobs): admins and reps stay assignable as applicators

**Decision (Mason, in chat, 2026-11-21, answering Sol round 8: "Admin and sales rep sometimes are applicators").** The
job screens keep offering admins and sales reps as applicators. The old applicator's dispatch staying open after such a
reassignment is today's dispatch behaviour, logged as KI-180; Mason owner-accepts that Sol finding.

## 2026-11-21 — #2047 (edit_jobs): applicator changes on completed jobs stay as today

**Decision (Mason, in chat, 2026-11-21, answering Sol round 7: "Keep today's rule").** Anyone who may edit jobs may
still change the applicator on a completed job; the new applicator then gets the usual 7-day record access. Mason
owner-accepts that Sol finding. Separately, `edit_jobs` now refuses an inactive or wrong-role applicator (a check, not
a rule change: the screens already offer only active applicators, admins and reps).

## 2026-11-21 — #2047 (edit_jobs): invoiced jobs are never changed by bulk job edits; cancel clash accepted

**Decision (Mason, in chat, 2026-11-21, answering Sol round 6).** (1) `edit_jobs` skips invoiced jobs for every
action, admins included; Mass Edit already hides them, and a stale screen must not move billed work or its applicator
access. (2) Two cancels on one booking at the same moment can make one fail safely, as today; logged as KI-179 for
Taha, and Mason owner-accepts that Sol finding.
**What it does:** a third deliberate exception to the #1979 parity rule; admins fix billed jobs through the invoice flow.

## 2026-11-21 — #2047 (edit_jobs): who may edit and delete jobs, and two job issues left for Taha

**Decision (Mason, in chat, 2026-11-21, answering Sol round 5).** (1) A sales rep whose Job Schedule page is blocked
for them is refused by `edit_jobs`, as the screens already block them. (2) Only an admin may delete a completed job; a
rep's delete skips it. (3) Changing a completed job's date stays allowed as today; logged as KI-177 for Taha's billing
work. (4) Partial cancel of a large booking stays as today; logged as KI-176 for Taha, and Mason will owner-accept that
Sol finding after the next round.
**What it does:** two deliberate exceptions to the #1979 "parity" rule (contract updated); no other job rule changes.

## 2026-11-21 — #2047 (job edits through edit_jobs, #1979 PR A) may have Sol rounds 5 to 10

**Decision (Mason, in chat, 2026-11-21: "Yes, allow 5–10").** PR #2047 may have its Sol review in rounds 5
through 10. Most earlier rounds re-reviewed the PR after staging merges, not repeated findings in its own code.
**What it does:** lifts the round cap for #2047 only, up to round 10; the stop rule (the same BLOCKER/HIGH
surviving two fix rounds goes back to Mason) and every other gate are unchanged.

## 2026-11-19 — #2047: Mason owner-accepted 2 Sol finding(s) at `d2525e72220a`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #2047 at `d2525e72220a` (base `c79b2a04d9b3`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (BLOCKER) at `docs/plans/2026-11-19-job-writes-through-rpcs-CONTRACT.md:3`, text sha256 `eda3e2570ce59129` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref ca71e5988000)
- Finding 2 (HIGH) at `supabase/migrations/20270131100000_job_writes_through_rpcs.sql:166`, text sha256 `847c3a966cb5ec80` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 6b963a8267f1)
## 2026-11-21 — #2068: Mason owner-accepted 4 Sol finding(s) at `1d9202dcb57d`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2068 at `1d9202dcb57d` (base `dab22364c6bc`) found 4 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201180000_grower_share_rep_needs_price_to_cover_cost.sql:296`, text sha256 `8c9208ce2bfc73a0` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref 541bb0106bf2)
- Finding 2 (HIGH) at `supabase/migrations/20270201180000_grower_share_rep_needs_price_to_cover_cost.sql:174`, text sha256 `1eccf829c6361a8d` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref 535732ca2aa9)
- Finding 3 (HIGH) at `supabase/migrations/20270201180000_grower_share_rep_needs_price_to_cover_cost.sql:312`, text sha256 `43b3d94fb469bf0a` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref 5d333eacec4e)
- Finding 4 (HIGH) at `scripts/smoke/grower-share-rep-cover-reverse.sql:31`, text sha256 `3a19afa1d0a31d5f` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref d424445cef65)

## 2026-11-21 — #2045: Mason owner-accepted 2 Sol finding(s) at `e6a349b6f20d`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2045 at `e6a349b6f20d` (base `18be091ef88f`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201195000_inventory_edge_cases_1942.sql:315`, text sha256 `90719fc7dc6123a9` (the wording stays with the proof, not here)
  Mason's reason: this cant happen in our business (ref 9a9e909b0dbd)
- Finding 2 (HIGH) at `supabase/migrations/20270201195000_inventory_edge_cases_1942.sql:307`, text sha256 `90d66f788657eace` (the wording stays with the proof, not here)
  Mason's reason: this cant happen in our bususines (ref aa35ddfaf298)

## 2026-11-21 — #2045: Mason owner-accepted 1 Sol finding(s) at `790859458268`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2045 at `790859458268` (base `a90d3b34fc7a`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201195000_inventory_edge_cases_1942.sql:315`, text sha256 `83a9f256b4f30c5e` (the wording stays with the proof, not here)
  Mason's reason: cant hapen (ref 5ed2ac568296)

## 2026-11-21 — #2045 may have Sol round 10 after merging staging

**Decision (Mason, in chat, 2026-11-21: "Yes, round 10").** PR #2045 (#1942 inventory edge cases) may have Sol round 10.
**Why:** after round 9, staging gained #2068, #2137, #2138 and #2143, and GitHub reported #2045 as conflicting. Merging staging in was clean, but staging had changed files this PR also edits, and a staging-bound branch has no carry-forward, so the merged head needs a full Sol review. The PR's own change is unchanged since round 9.

## 2026-11-21 — #2068: Mason owner-accepted 3 Sol finding(s) at `2f04db346c0b`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2068 at `2f04db346c0b` (base `912dd819a01f`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201135000_grower_share_rep_needs_price_to_cover_cost.sql:296`, text sha256 `478b5ca87698ebe6` (the wording stays with the proof, not here)
  Mason's reason: reps knowing cost is acceptable , decided 11-20 (ref e09c1e3b226e)
- Finding 2 (HIGH) at `supabase/migrations/20270201135000_grower_share_rep_needs_price_to_cover_cost.sql:174`, text sha256 `102a19fdd69df789` (the wording stays with the proof, not here)
  Mason's reason: this can't happen in our buisness (ref 90055eb3a0d6)
- Finding 3 (HIGH) at `supabase/migrations/20270201135000_grower_share_rep_needs_price_to_cover_cost.sql:312`, text sha256 `2295df5619029f50` (the wording stays with the proof, not here)
  Mason's reason: nowhere near 9999 invoices a year (ref 0b77a9cf87d8)
## 2026-11-21 — Any rep may edit any draft field-application invoice (rep-scope fix dropped)

**Decision (Mason, in chat, 2026-11-21: "Drop the fix").** A sales rep may save, change billing on, and change applied details (applicator, weather, carrier water) of ANY draft or unposted field-application invoice, not only their own, as the app works today. The planned fix (`docs/plans/2026-11-21-field-invoice-rep-scope-CONTRACT.md`) is dropped and nothing was built. The KI-01 related low and the field-invoice part of KI-03 are accepted.
**What this changes:** for field-application invoice edits only, it narrows the 2026-10-13 `INVOICE_SCOPE_DENIED` rule below ("a rep changes or posts only an existing invoice under their own name"). Checks already built stay: posting (`post_invoice`, `post_invoice_group`) and the split-invoice save (`SPLIT_SET_NOT_OWNED`) still require the rep's own invoice, delete stays admin-only, and posted invoices stay locked. The rest of KI-03 (unpost, transfer, consolidate, wider rep reads) is unchanged and waits for Taha after 2026-12-15.
**Why:** Mason's call; field invoices are shared work across reps today.

## 2026-11-21 — #2051: Mason owner-accepted 1 Sol finding(s) at `d3b16f425dc9`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2051 at `d3b16f425dc9` (base `ccefd47221c0`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201100000_page_access_locks_reports.sql:670`, text sha256 `5936f6b886f393ac` (the wording stays with the proof, not here)
  Mason's reason: a rep never has record book or product hidden on top of repirts (ref 604ba71bdaf6)


## 2026-11-21 — #2045 may have one more Sol round (round 9)

**Decision (Mason, in chat, 2026-11-21: "Yes, round 9").** PR #2045 (#1942 inventory edge cases) may have Sol round 9.
**Why:** #2068 merged migration `20270201180000`, so #2045's migration needed a newer stamp (`20270201141000` → `20270201195000`). The restamp carry refused because the reviewed proof sits two commits back (a DECISION_LOG reorder came after it), and rewriting history isn't allowed. The PR's own SQL is unchanged since round 8. Mason also chose to track the Codex App P2 (doubled repeated-line short-stock warning) as follow-up #2135 instead of fixing it here.

## 2026-11-21 — #2045: Mason owner-accepted 2 Sol finding(s) at `2020eb077d1e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2045 at `2020eb077d1e` (base `a90d3b34fc7a`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (BLOCKER) at `supabase/migrations/20270130110000_inventory_edge_cases_1942.sql:1`, text sha256 `79bf2ebf7c7a05c4` (the wording stays with the proof, not here)
  Mason's reason: this cant happen in our buisnesss (ref 67585e7a72ad)
- Finding 2 (HIGH) at `supabase/migrations/20270130110000_inventory_edge_cases_1942.sql:315`, text sha256 `2b013711c231adff` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref ff779839a0d5)

## 2026-11-21 — #2045 may have two more Sol rounds (rounds 7 and 8)

**Decision (Mason, in chat, 2026-11-21: "Yes 2 more").** PR #2045 (#1942 inventory edge cases) may have two more Sol rounds (rounds 7 and 8).
**Why:** after Mason owner-accepted round 6's one HIGH finding, staging moved again and GitHub reported a conflict, so staging had to be merged in and the merge gate needs a fresh Sol review of the new head. The PR's own change is unchanged since round 6.
## 2026-11-21 — #2051 (KI-119): Mason chose to fix Sol round 4's year-end summary finding

**Decision (Mason, 2026-11-21, "Fix it").** Sol round 4 on PR #2051 found that the one-customer year-end summary stays open to a sales rep with both Reports and Customers hidden. Mason chose a fix over an owner-accept: that summary is now refused only when BOTH pages are hidden (either page alone keeps it; admins always pass). This entry names #2051 so Sol may run round 5 on it.

## 2026-11-20 — #2051: Mason owner-accepted 1 Sol finding(s) at `4294c88e1cfa`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-20).** Sol's review of PR #2051 at `4294c88e1cfa` (base `e4e6e11fae1c`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201100000_page_access_locks_reports.sql:524`, text sha256 `635a35ee3770de64` (the wording stays with the proof, not here)
  Mason's reason: this doesn't happen in our buisness (ref 8e75ba46f8ee)

## 2026-11-19 — Page Access is a real lock (KI-119); reps keep credit terms (KI-120)

**Decision (Mason, in chat, 2026-11-19).** Settings → Page Access is a real security control, not menu tidiness (To-Do decision 16). Scope: "actions + reports". Reports now: the database refuses Reports Library and Sales Reports data to a person with that page hidden (`20270201100000`). Money later: the invoice and payment actions wait for Taha after 2026-12-15 (KI-169). Logbook reports are for admins and sales reps only. Reps keep payment terms, finance-charge settings, parent customer and default application service (To-Do decision 18; KI-120 accepted, no code).
**Why:** a hidden page should mean the person cannot get that data, while billing stays in Taha's hands until his plan lands.
## 2026-11-20 — Mason's release pass: go live without codes or waiting for Taha

**Decision (Mason, in chat, 2026-11-20: "i want to prior authorize a session to take multiple pr live overnight while
i sleep ... i give prior authorization and the agent do what is best"; "deletions should never be automatic"; "if agent
changes things that is for good shouldnt hold us up").** Mason starts a message with `ship the release` or
`go live #<n>`; that Claude session may then take that release or hotfix live for 24 hours, including its
non-destructive migrations, the merge into `main` and the back-merge, with no wait for Taha's merge or his
`Ready to merge:` comment. `stop the release` withdraws it. The pass binds to the PR, not its head. A migration that
deletes data still needs Mason's own reply, now a plain `yes`, good for 24 hours and surviving head moves (the SQL may
not change). The agent stops only for genuine business decisions (AGENTS.md). Taha's 4-hour hold and `hold` comments,
every check, Sol and the apply proofs are unchanged; Codex still hands live work to Claude. A destructive migration may
now merge into `staging` (test data); live still needs his `yes`. **Accepted residual:** like every chat-reply record
here, an agent could forge the pass file; Sol's plan review (48 findings) also asked for a server-side approval store,
a rehearsed restore and a production window shared with Taha, which Mason chose not to build now. Sol's whole-branch
review of the build (20 findings: loose command wording, widening renews the 24 hours, no forced `Ready to merge`
freeze under a pass, a partial apply not ending other passes, a `yes` surviving edits to another migration in the PR)
was put to him with a tightening plan; he declined it ("this is too strict i want less rules and guards"). Those are
accepted residuals; do not re-raise them as blockers on this PR.
## 2026-11-21 — #2045 may have one more Sol round (round 7)

**Decision (Mason, in chat, 2026-11-21: "Yes, one more round").** PR #2045 (#1942 inventory edge cases) may have one more Sol round (round 7).
**Why:** #2038 merged into staging first and added RPC contract test entries beside #2045's, so staging had to be merged in again to clear a conflict in `src/lib/rpcContracts.test.ts`. The PR's own change is unchanged since its last owner-accepted round.

## 2026-11-20 — Booking levels: Firm / Maybe / "Just quoting"; Likely removed; inventory plan v5

**Decision (Mason, in chat, 2026-11-20).** A booking section is Firm, Maybe or blank ("Just quoting"). Likely is removed. Among booking levels only Firm buys and sets stock aside. Maybe is shown as a total and never buys or holds. Blank counts nowhere, even after the booking is sent. Also decided:
- Purchasing shows the exact shortfall, with no pack rounding (the PO is rounded by hand).
- The Forecast tab stays.
- Order-by dates have no weekend or holiday adjustment.
- A late PO turns red after 14 days.
- A heads-up from Sep 15 warns of the Oct 1 hold release.
- T1 is skipped.

**Why:** keep the levels simple and buy only on a grower's yes.
**What this implies:** `docs/plans/2026-11-20-booking-confidence-rules.md` and `docs/plans/2026-11-20-inventory-purchasing-and-bookings-PLAN.md` are the build plan. A one-time switch-on (Planned bookings → Firm) must land before Plan A PR 3. It sits in Taha's area through Dec 15, so the switch-on and any booking or hold writer change is Taha's.

## 2026-11-18 — CMP-2 (Brand vs Generic rebuild) waits for real ingredient data

**Decision (Mason, in chat, 2026-11-18: "Fill chemistry first").** Live check that day: 0 `active_ingredients`, 0 parents with ingredient rows, 0 mode-of-action rows, 0 `ingredient_map` rows. The comparison is built entirely from ingredient strengths, so a page built now would show every row as incomplete. He was offered "build now on test data" and "a price-per-acre slice only", and chose to fill the chemistry first.
**What this forbids/implies:** no CMP-2 code starts until the "Start when" list in `docs/plans/2026-11-18-product-CMP2-BUILD-SHEET.md` is met: chemistry filled (DM-4 EPA lookup, DM-1b workbook or reviewed manual entry), MOA-1 landed with its group load, and RT-4 live. The next Product Master step is filling the chemistry, not CMP-2.
## 2026-11-20 — #2050: Mason owner-accepted 1 Sol finding(s) at `e4960bf1340d`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-20).** Sol's review of PR #2050 at `e4960bf1340d` (base `e4e6e11fae1c`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270129171000_field_app_refuses_product_without_sold_unit.sql:39`, text sha256 `30caf38e89c4de39` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business) (ref 23d2a64b72fd)

## 2026-11-21 — #2045: Mason owner-accepted 1 Sol finding(s) at `b75d3a0306ca`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2045 at `b75d3a0306ca` (base `ca1ed13c47fd`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270130110000_inventory_edge_cases_1942.sql:315`, text sha256 `d98bb40a0d45e8e1` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen (ref 622226788197)

## 2026-11-21 — #2045 may have one more Sol round (round 6)

**Decision (Mason, in chat, 2026-11-21: "Yes, one more each").** PR #2045 (#1942 inventory edge cases) may have one more Sol round (round 6).
**Why:** after release #1990 and its back-merge, staging had to be merged in to clear a conflict, so the merge gate needs a fresh Sol review of the new head. The PR's own change is unchanged since its last clean or owner-accepted round.

## 2026-11-19 — #2045: Mason owner-accepted 1 Sol finding(s) at `41bdb733685d`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #2045 at `41bdb733685d` (base `677a28765975`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270130110000_inventory_edge_cases_1942.sql:315`, text sha256 `648cf1f5d3416edc` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref fc76edc08939)

## 2026-11-19 — #2045 may have up to two more Sol rounds (5-6)

**Decision (Mason, in chat, 2026-11-19: "Approve up to 2 more").** PR #2045 (#1942 inventory edge cases) may have Sol rounds 5 and 6.
**Why:** Sol round 4 found a real one-line gap in the new stock-row locking (a row committed between the two lock passes was not locked), now fixed and proven. Earlier rounds also counted a migration-stamp rename forced by staging moving.

## 2026-11-19 — #1942: Mason drops the open-stock-count guard from the migration

**Decision (Mason, in chat via the coordinating session, 2026-11-19: "Drop the guard"; "none of the stock is real in live app so no need to be worried on that").** Migration `20270130110000_inventory_edge_cases_1942` no longer locks `cycle_count_items` or refuses to apply while an open stock count has saved lines.
**Why:** that guard drew a new HIGH in three rounds (Luna r1, Luna r4, Sol r2), so the stop rule fired. Without it, the worst case is today's behaviour: a count saved before the apply and completed after it can land up to 0.00005 of a unit off, and only on stock with more than 4 decimals. Live stock is not real yet.
**What it does:** the apply no longer waits on open counts. A read-only check for open counts before the apply is optional. Every other #1942 check and gate is unchanged.
## 2026-11-21 — #2038: Mason owner-accepted 2 Sol finding(s) at `9b5598f5d0d1`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2038 at `9b5598f5d0d1` (base `ca1ed13c47fd`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270130100000_epa_batch_commit_checks_at_save.sql:88`, text sha256 `1ac62581b10666ca` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen (ref cf87dc0055f9)
- Finding 2 (HIGH) at `supabase/migrations/20270130100000_epa_batch_commit_checks_at_save.sql:143`, text sha256 `0e4369772881fb34` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen (ref a691a7b87a16)

## 2026-11-21 — #2038 may have one more Sol round (round 7)

**Decision (Mason, in chat, 2026-11-21: "Yes, one more each").** PR #2038 (#1976 EPA batch save check) may have one more Sol round (round 7).
**Why:** after release #1990 and its back-merge, staging had to be merged in to clear a conflict, so the merge gate needs a fresh Sol review of the new head. The PR's own change is unchanged since its last clean or owner-accepted round.

## 2026-11-19 — #2038: Mason owner-accepted 2 Sol finding(s) at `8e5eb30ccb22`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #2038 at `8e5eb30ccb22` (base `62ccaeaa2a7b`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270130100000_epa_batch_commit_checks_at_save.sql:88`, text sha256 `ca8573d6db3fd3ce` (the wording stays with the proof, not here)
  Mason's reason: both lookups fetch the same EPA data (ref e033590e65ec)
- Finding 2 (HIGH) at `supabase/migrations/20270130100000_epa_batch_commit_checks_at_save.sql:143`, text sha256 `8662efbcd11758a1` (the wording stays with the proof, not here)
  Mason's reason: re-running the lookup brings it back (ref e11881672f0a)

## 2026-11-19 — #2038 may have Sol round 6

**Decision (Mason, in chat, 2026-11-19: "Accept + round 6").** PR #2038 (#1976) may have Sol round 6. Mason judges the lookup race (a lookup started between the batch's screen check and its own lookup) a business non-issue: both lookups fetch the same EPA data, and the admin can re-run theirs.
**Why:** round 5's other HIGH (no release smoke chain for `commit_epa_proposal_batch`) was fixed in a new commit, so the head needs a fresh review.

## 2026-11-19 — #2038 may have Sol round 5

**Decision (Mason, in chat, 2026-11-19: "Approve round 5").** PR #2038 (#1976, EPA batch save checks in the database) may have Sol round 5.
**Why:** the pre-push check required a regenerated workflow map (`docs/app-workflow-map.html`, its RPC count goes from 361 to 362), so the pushed head is one commit past the head Sol round 4 reviewed. The code reviewed in round 4 is unchanged.
## 2026-11-20 — #1990: Mason owner-accepted 5 Sol finding(s) at `b145a1514838`
## 2026-11-21 — #2048: Mason owner-accepted 1 Sol finding(s) at `44d70d8bf839`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-21).** Sol's review of PR #2048 at `44d70d8bf839` (base `ca1ed13c47fd`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201120000_inactive_customer_refuses_new_work.sql:144`, text sha256 `5ea6254975308c7b` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen (ref 6738a97a5e50)

## 2026-11-21 — #2048 may have one more Sol round (round 6)

**Decision (Mason, in chat, 2026-11-21: "Yes, one more each").** PR #2048 (#2000 inactive customer refuses new work) may have one more Sol round (round 6).
**Why:** after release #1990 and its back-merge, staging had to be merged in to clear a conflict, so the merge gate needs a fresh Sol review of the new head. The PR's own change is unchanged since its last clean or owner-accepted round.

## 2026-11-19 — #2048: Mason owner-accepted 1 Sol finding(s) at `97c98ae44e88`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #2048 at `97c98ae44e88` (base `c0b544a2383e`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201120000_inactive_customer_refuses_new_work.sql:144`, text sha256 `5e2922251fd2fb0f` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref d5394f1fb1d6)

## 2026-11-19 — #2048: Mason owner-accepted 1 Sol finding(s) at `305882be9698`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #2048 at `305882be9698` (base `c0b544a2383e`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270201120000_inactive_customer_refuses_new_work.sql:138`, text sha256 `a0f64e129e986705` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 21555f0ab195)

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-20).** Sol's review of PR #1990 at `b145a1514838` (base `5740b6c076ea`) found 5 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270109100200_sales_tax_checkbox.sql:433`, text sha256 `7af8d6a6d1bd6424` (the wording stays with the proof, not here)
  Mason's reason: this cant happen (ref 18b700d7c2f5)
- Finding 2 (HIGH) at `supabase/migrations/20270125163000_ki81_invoices_bill_sent_quote_price.sql:106`, text sha256 `d7d2b6fb22f9f6d9` (the wording stays with the proof, not here)
  Mason's reason: cant  happen in buisness (ref 25b4764b7e43)
- Finding 3 (HIGH) at `supabase/migrations/20270129180000_ki81_quote_line_sent_field.sql:156`, text sha256 `ad3386c2899cd899` (the wording stays with the proof, not here)
  Mason's reason: this cant happen in our business (ref 5af6a1d395fa)
- Finding 4 (HIGH) at `supabase/migrations/20270125100000_product_rate_cutover.sql:249`, text sha256 `5ec6a9d9c7841899` (the wording stays with the proof, not here)
  Mason's reason: this cant happen buisness (ref bc310644bea1)
- Finding 5 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:90`, text sha256 `5b2f04ce0e54b88d` (the wording stays with the proof, not here)
  Mason's reason: this canot happen (ref fd14bce41f72)

## 2026-11-20 — #1990: Mason owner-accepted 4 Sol finding(s) at `a16895a707cf`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-20).** Sol's review of PR #1990 at `a16895a707cf` (base `eea1937e1a1a`) found 4 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270109100200_sales_tax_checkbox.sql:433`, text sha256 `7ae2339e964c8d01` (the wording stays with the proof, not here)
  Mason's reason: rollout gap closes when release lands (ref d1831a775c1a)
- Finding 2 (HIGH) at `supabase/migrations/20270117120000_billing_sol_fixes_staging.sql:132`, text sha256 `2ff8d6f0eb3d6aee` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our buisness (ref e7a52bc9e5a2)
- Finding 3 (HIGH) at `supabase/migrations/20270129180000_ki81_quote_line_sent_field.sql:156`, text sha256 `948c098efe541485` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref e494f6a5a5a0)
- Finding 4 (HIGH) at `supabase/migrations/20270125100000_product_rate_cutover.sql:249`, text sha256 `56e7fe9a98e092e3` (the wording stays with the proof, not here)
  Mason's reason: this cannot happen in our buinsess (ref 85fd875bb797)

## 2026-11-20 — Release #1990: split the gate files out; release rule 4 removed

**Decision (Mason, in chat, 2026-11-20: "Yes, split it", then "Yes, go ahead").** Stop adding Sol release rules. The
release's tool and guard files (the gate files `owner-accept-sol-finding.mjs` refuses) go to `main` in their own hotfix,
so #1990 no longer changes any of them and Mason can accept its remaining Sol findings by name, each kept on a tracked
issue. **What changes:** release rule 4 (`RELEASE_PRIOR_ROUND_HEAD`, entry below) is removed, since Sol round 56 rated it
a BLOCKER and the accepts replace it. A `package.json` or `package-lock.json` that differs from the release's fork point
only in its own version number no longer counts as a gate file (`packageVersionOnlyChange` in
`.claude/hooks/sol-accept-lib.mjs`), because the release bot raises that number on every release; any dependency or
script change in those files still counts. Every other gate is unchanged.

## 2026-11-20 — Release #1990: only code changed since the previous Sol round blocks

**Decision (Mason, in chat, 2026-11-20: "Yes, adopt it"; proposed by Taha in Slack).** From Sol round 55 on
release #1990 (head `28e3cf7ed`), a finding blocks the release only when it is in a file the candidate changes since
the previous round's head. Findings in files that round already reviewed go on tracked issues (round 55: #2069-#2073)
for next week's fixes. **Why:** each of 55 rounds found new items in the same large billing functions, so the release
could not finish; live has no real sales yet. **What it does:** release rule 4 in `scripts/write-codex-push-proof.mjs`
(`RELEASE_PRIOR_ROUND_HEAD`) gives Sol the wrapper-computed list of files changed since that head; a finding whose
causing lines are all in other files is tagged `[PRIOR-ROUND]` and listed under RELEASE FOLLOW-UPS. A finding in a
changed file, or one a change makes newly reachable, still blocks. Move the head to each new round's head; clear it
after the release lands. Every other gate is unchanged.

## 2026-11-20 — Release #1990 ships with three named known issues

**Decision (Mason, in chat, 2026-11-20: "Yes, add the rule"; Taha agreed in Slack).** Release #1990 ships today.
Three Sol findings on head `ff46f6ca5` are known issues, each on a tracked issue and fixed before next week's release:
#2064 (`20270120150000` `_enforce_below_cost_line`), #2065 (`20270129150000` `_enforce_booking_live_job_rules`) and
#2066 (`20270109100200` `_return_customer_line_share`). **Why:** live has no real sales yet, Sol has found new items
on every round of this release (round 54), and owner-accepts stay refused on release PRs that touch gate files.
**What it does:** release rule 3 in `scripts/write-codex-push-proof.mjs` (`RELEASE_KNOWN_ISSUES`) tags only those
findings, in only those functions; any other finding, including a different one in the same function, still blocks.
Clear the list after the release lands. Every other gate is unchanged.
**Cleared (Mason, 2026-11-21, "Yes, remove it"):** #1990 landed, so the list is empty and release rule 3 drops out of the
release prompt until Mason names new known issues for a future release. #2064-#2066 stay open as normal issues.

## 2026-11-20 — Release rule 1 also covers unchanged live lines inside a changed function

**Decision (Mason, in chat, 2026-11-20: "Yes, both" to logging Sol's #1990 findings 1 and 2 as tracked issues, then
"Yes, loosen it").** Rule 1 below also covers a finding inside a function the release changes when every line causing
it is copied unchanged from the live (base) definition and live already has the same defect, reachable the same way.
It goes on a tracked issue and does not hold the release. A defect that any changed line introduces, widens or makes
newly reachable still blocks. First case: `20270129171000` `_save_field_app_invoice_impl_20260714` (lines 262 and
298 match live; issue #2058). **What it does:** the release rules in `scripts/write-codex-push-proof.mjs`; every other
gate is unchanged.

## 2026-11-20 — Release #1990: two release review rules, Sol past the round cap, field-app draft finding accepted

**Decision (Mason, in chat, 2026-11-20: "yes do both rules"), asked for by Taha.** For release PR #1990 and later
release PRs (`release/next` into `main`):

1. **Live and unchanged code.** A Sol or migration-reviewer finding inside a database function whose body at the
   reviewed head is byte-identical to the live definition (a read-only comparison against live `pg_proc.prosrc`,
   recorded with the proof) is code the release does not change. It goes on a tracked GitHub issue for Taha's
   follow-up and does not hold the release. Findings in new or changed code still block.
2. **Self-abort under an absent live condition.** A finding whose only effect is that a migration aborts its own
   apply (full rollback), under a live data condition the migration's record shows absent with read-only live
   evidence, re-checked read-only right before the apply with the result posted on the PR, does not hold the
   release. First case: `20270109100400` aborts its backfill if a posted return credit has an unlinked line
   (live: 0 posted credit memos).

**Also decided:** release #1990 may have its Sol review past the round cap today. Mason accepts the
`20270129171000` finding that a field-application draft saved before the upgrade is not re-checked (live has 0
such drafts; first recorded for #2050 on 2026-11-19).

**What it does:** the Sol review instructions in `scripts/write-codex-push-proof.mjs` (release reviews only) and the
`migration-drift-reviewer` and `rls-security-reviewer` charters carry both rules. Owner-accepts stay refused on
release PRs that touch gate files; every other gate is unchanged.

## 2026-11-19 — #2050 (release #1990 Sol #2 fix) may have Sol round 5; old drafts are not re-checked

**Decision (Mason, in chat, 2026-11-19: "Yes, accept #1, fix #2" and "Yes, push it").** PR #2050 may have its Sol
review in round 5. Mason accepts that a field-application draft saved before `20270129171000` is applied is not
re-checked by it (Sol round 4 finding 1): live has 0 field-application invoices with a product line and 0 products
without a sold unit. **What it does:** the round-4 test-script finding is fixed on #2050; every other gate is unchanged.

## 2026-11-19 — Every product must have a sold unit (release #1990 Sol #2 fix, branch `claude/release-fix-sol2`)

**Decision (Mason, in chat, 2026-11-19: "Yes, simplify").** Migration `20270129171000` makes a product's sold unit
(`products.inventory_unit`) required, with at least one letter or digit, instead of scanning old field-application
drafts and locking tables while it installs. **Why:** Sol rounds 1-3 on the scan found a new timing gap each round;
live has 0 products without a sold unit and 0 field-application invoices with product lines, so a hard rule closes
the per-gallon-price-times-ounces gap for good. **Cost:** a product can no longer be created or saved without its sold
unit. The field-application saves keep refusing such a line and keep `ACTOR_MISMATCH`. A product-row lock during the
save and a server-side unit check on posting are follow-ups, not this fix.

## 2026-11-19 — #1997: Mason owner-accepted 7 Sol finding(s) at `994795d9e03e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1997 at `994795d9e03e` (base `ded769b690d0`) found 7 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:129`, text sha256 `de58d9c249796ea0` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 790e8f66a328)
- Finding 2 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:112`, text sha256 `2eab717a1e5f38e1` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref a4294f160ded)
- Finding 3 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:96`, text sha256 `8c37547165bb427d` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref d574a68b7024)
- Finding 4 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:92`, text sha256 `09b0e88a75b60ff8` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref b5b91eeb8e56)
- Finding 5 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:116`, text sha256 `3a0bd176d900fbcc` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref dbf01fddb2a5)
- Finding 6 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:115`, text sha256 `762db17704647daf` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 32f20e28e41c)
- Finding 7 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:90`, text sha256 `a40417b90ac4c30a` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 7d89581b0add)

## 2026-11-19 — #1997 may have up to three more Sol rounds (6-8)

**Decision (Mason, in chat, 2026-11-19: "Approve up to 3 more").** PR #1997 (KI-148 customer deactivation) may have Sol rounds 6 to 8.
**Why:** the branch had to merge `staging` to clear a decision-log conflict. That brought other people's database changes into its diff, so the merge gate needs a fresh Sol review. The KI-148 code is unchanged since round 5.

## 2026-11-19 — #1997: Mason owner-accepted 3 Sol finding(s) at `9db7ae3c3924`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1997 at `9db7ae3c3924` (base `872252698adb`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:129`, text sha256 `293dc845726365fc` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 51f9d23991cf)
- Finding 2 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:92`, text sha256 `ccdc0f56b1a9e785` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref dde574efc71c)
- Finding 3 (HIGH) at `supabase/migrations/20270128140000_customer_deactivation_checks_open_work.sql:115`, text sha256 `24b7481390411b3e` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref d9410fa1767f)

## 2026-11-19 — KI-148 (#1997): unbilled work and prepay block deactivation; Sol round 5

**Decision (Mason, in chat, 2026-11-19, on Taha's review of PR #1997).**
- Deactivation is also refused while the customer has a draft or unposted invoice, a spray job not yet billed
  (scheduled, in progress, or completed with no invoice), or prepay money on account (balance not zero).
  **Why:** statements, finance charges and the prepay apply and reconcile runs read only active customers, so that
  money would drop out of them.
- An approved or received return still waiting for its credit also blocks. A farm-group parent with active children
  does not.
- PR #1997 may have a fifth Sol round (round 5) to review this change.

## 2026-11-19 — KI-148: no lock; Mason removes the wait-for-work lock from the deactivation guard

The `FOR UPDATE` wait added after Sol round 1 drew HIGHs five rounds running (deadlocks with payments and billing,
deliveries filed under another customer). Mason chose to remove it: the guard counts all five kinds in one statement
with no row locks, and work saved at the same moment as the deactivation is not caught (extends the 2026-11-18 entry).

## 2026-11-18 — KI-148: Mason accepts the split-second limit on customer deactivation

The deactivation guard (`20270128140000`) waits for new orders, deliveries, holds, quotes and invoices still being saved,
then checks all five at once. Existing work switched back to open by a status change in the same moment, or work added
after the deactivation, is not caught. The stop rule fired (Sol r1, Luna r2, Luna r3 HIGHs on this timing mechanism);
Mason chose to accept the limit rather than build "an inactive customer can never have open work" (follow-up).
## 2026-11-19 — Release #1990 may have its Sol review past the round cap

**Decision (Mason, in chat, 2026-11-19: "yes, Sol may review release #1990").** The weekly release PR #1990 (`release/next` into `main`) may have its Sol review although the round counter reads 49.
**Why:** the counter counts every Sol-reviewed commit the release contains, so the 48 earlier rounds are the week's feature PRs' own reviews, not repeated findings on the release.
**What it does:** lets Sol review the release head before its migrations go live. Every other gate is unchanged: a clean Sol review of the exact release head, green checks, Taha's `Ready to merge`, and Mason's own approval for each migration the apply guard parks.

## 2026-11-19 — #1991: Mason owner-accepted 1 Sol finding(s) at `25a163b7ad7b`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1991 at `25a163b7ad7b` (base `0c63a967772d`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127200000_ki146_farm_group_no_loops.sql:70`, text sha256 `816a8ed2f633f4ff` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 71b7669ab8e4)

## 2026-11-18 — #1991: Mason owner-accepted 1 Sol finding(s) at `a18f7b2f4886`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1991 at `a18f7b2f4886` (base `a93fb9e85265`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127200000_ki146_farm_group_no_loops.sql:70`, text sha256 `5811d486bcdcd6e2` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref e9f14c614cdb)
## 2026-11-19 — #1981: Mason owner-accepted 2 Sol finding(s) at `5b12081fb2dc`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1981 at `5b12081fb2dc` (base `0c63a967772d`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127130000_security_batch_ki121_ki123.sql:116`, text sha256 `2bc45f6c791c93e2` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 375e32bffcc5)
- Finding 2 (HIGH) at `scripts/smoke/security-batch-ki123-reverse.sql:48`, text sha256 `3cc8b0f2c428da62` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen in our business (ref ca859ce584bf)

## 2026-11-18 — #1981: Mason owner-accepted 1 Sol finding(s) at `cc76d83defe0`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1981 at `cc76d83defe0` (base `5f87729d2685`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127130000_security_batch_ki121_ki123.sql:116`, text sha256 `df7f6d7c8cdfd3eb` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business) (ref 9182dd28109e)

## 2026-11-18 — Security batch: refuse, never relabel, existing password-reset activity rows (#1981)

**Decision (Mason, in chat, 2026-11-18), after Sol round 4 on #1981 raised a HIGH on the reset-audit rows (third round on that mechanism).** Migration `20270127130000` no longer relabels earlier `auth_password_reset*` activity rows as `unverified_`: its preflight refuses to apply while any such row exists, and a person reviews them first. Chosen over keeping the relabel, which would have mislabelled genuine server records on a re-apply after rollback. Live had 0 such rows on 2026-11-18. Sol round 5 on #1981 may run.
## 2026-11-19 — #1974: Mason owner-accepted 3 Sol finding(s) at `a84b2ab1e795`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-19).** Sol's review of PR #1974 at `a84b2ab1e795` (base `0c63a967772d`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127120000_booking_live_job_guard.sql:186`, text sha256 `fb32d1c770179a1a` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen in our buisness (ref ef24b79ecb30)
- Finding 2 (HIGH) at `supabase/migrations/20270127120000_booking_live_job_guard.sql:97`, text sha256 `3e9eed573b6c94b8` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen in our buisness (ref 8d6231b9e781)
- Finding 3 (HIGH) at `docs/manual/DECISION_LOG.md:11`, text sha256 `72ac1cc3159989e0` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business) (ref a7d915179b07)

## 2026-11-19 — #1974 may have a ninth Sol round

**Decision (Mason, in chat, 2026-11-19: "Approve round 9").** PR #1974 (#1959 booking live-job guard) may have one more Sol round (round 9).
**Why:** round 8 was spent on `cf833149` by an earlier session that saved no proof, and the head then had to take a merge of `staging` (GitHub cannot apply the DECISION_LOG union merge) plus the decision-log note below. No migration or app code of #1974 changed.

## 2026-11-18 — #1974: answers to Taha's re-review (admin path; closing with a scheduled job)

**Decision (Mason, in chat, 2026-11-18: "1 yes I agree" / "Warn don't block").**
- A rep can't decline a booking whose linked job is completed. The intended fix is the admin path: with `app.admin_override` on, cancel the job, then decline (or close the booking short or as applied). No dedicated admin button.
- Closing a booking as applied while a job on it is still scheduled stays allowed; the screen should warn first. Not part of #1974 (it doesn't touch `close_quote_as_applied`); a follow-up.
- Taha's LOW (a job linked only by booking skips the scheduler's section and planned checks) is at the line Mason owner-accepted in Sol round 7 (`20270127120000_booking_live_job_guard.sql:178`), so it is treated as covered by that acceptance.

## 2026-11-18 — #1974 may have an eighth Sol round to replace a lost proof

**Decision (Mason, in chat, 2026-11-18: "I approve the 8th round").** PR #1974 (#1959 booking live-job guard) may have one more Sol round (round 8).
**Why:** the owner-accepted Sol proof for #1974 lived in the folder of the session that built it, which was deleted; it could not be carried across the later `staging` merge, so the merge gate had no proof. No code changed since Mason's acceptance.
**What it does:** unlocks one full Sol review of the current head. If Sol raises the finding Mason already accepted, he re-accepts it with `accept <code>`; any new BLOCKER/HIGH goes back to him. Every other gate is unchanged.

## 2026-11-18 — #1974: Mason owner-accepted 1 Sol finding(s) at `c465339bc70c`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1974 at `c465339bc70c` (base `59a711b8cd8b`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127120000_booking_live_job_guard.sql:178`, text sha256 `2a84b5eee3c4c51b` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref b798ec12d11b)

## 2026-11-18 — Sol round 5 on PR #1974 (#1959 booking live-job guard)

**Decision (Mason, in chat, 2026-11-18: "yes, run Sol round 5").** Sol round 4 on PR #1974 found a HIGH on the nightly alert (planned bookings, the only kind the scheduler makes jobs from, were left out) and a MED on section id renames; both are fixed. This is a new finding area, not the section-move mechanism Mason already ruled on, so he approved one more Sol round rather than a re-plan. Later the same day (Mason, in chat: "i approve up to 3 more rounds before coming to me") he widened this to up to three more review rounds on PR #1974 (Sol rounds 5-7) before the stop-and-ask rule applies again.

## 2026-11-18 — Bookings with a live spray job: the database enforces the rules; nightly expiry skips them; Cancel blocked (#1959)

**Decision (Mason, in chat, 2026-11-18: "yes to both").**
- The nightly auto-expire skips a past-date booking that has a live spray job (not cancelled, not deleted) and sends its rep the existing "Booking past its date" alert once per expiry date, instead of failing the night's batch.
- Cancelling a booking is blocked while a live spray job comes from it, with the same "cancel the job first" message as accept, decline and expire (extends the 2026-11-17 rule).
- **Mason, 2026-11-18 ("Let it close (Recommended)"):** a booking may still close as accepted, even with a live spray job, once every booked product is fully drawn onto orders; that is how a Partial Order closes a booking on its last draw. Without this, that sale would fail.
- **Mason, 2026-11-18 (typed in chat: "A"):** a live spray job's link to its booking and section is fixed. To move a job to another booking, cancel it and schedule a new one; a section with a live job stays on its booking.
- **Mason, 2026-11-18 (typed in chat: "close it"):** that includes a section deleted and re-created under the same id: it can only come back on the booking its job came from (Sol round 3).
- **Mason, 2026-11-18 ("Require both (Recommended)", relayed):** every spray job made from a booking section must also name that booking; the database refuses one that does not. The scheduler already does this; live had no section-linked job breaking it.
- The rules (no accept, decline, expire or cancel, and no customer change, while a live job exists) now hold in the database for every write path, not only the booking save. Contract: `docs/plans/2026-11-18-booking-live-job-guard-CONTRACT.md`.

## 2026-11-18 — #1982 may have a fifth Sol round; the cycle-count page locks behind its confirmations

**Decision (Mason, in chat, 2026-11-18: "Yes, round 5").** PR #1982 (cycle-count confirmations open on top of the count window) may have one more Sol round (round 5).
**Why:** Sol rounds 1-4 each found a new way for keyboard focus to get behind a confirmation box (the shared Modal's focus trap only wraps at its ends; `components/ui` is hands-off until Taha's UI PRs land). Instead of closing one path per round, the whole cycle-count page (list and count window) is now inert while any confirmation is open, and opening or closing a count window closes every open confirmation.
**What it does:** unlocks one Sol review of the new head. Every other gate is unchanged: it still needs a clean Sol review, green checks and Taha's 4-hour hold before it merges into `staging`. Remaining smaller items: #1987.

## 2026-11-18 — #1971: Mason owner-accepted 1 Sol finding(s) at `3d37b06e956c`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1971 at `3d37b06e956c` (base `59a711b8cd8b`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270127110000_booking_timing_purchasing_plan.sql:51`, text sha256 `f2a425bd7657e590` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our busines (ref 19f21d343eea)

## 2026-11-18 — Purchasing plan: no "expedite a later PO" alternative; a Maybe booking's held stock follows its confidence (Bookings PR 1b, #1971)

**Decision (Mason, in chat, 2026-11-18), after Sol round 3 on Bookings PR 1b raised a HIGH on each rule (third round on each).** (1) `get_purchasing_plan` suggestions no longer carry a `later_po` "expedite this PO instead" alternative: it could not show the shortage that moving a PO earlier leaves for a later need. Open POs stay listed; it may return later, built to re-plan the knock-on need. (2) A crop-program hold on a booking that books that product follows the booking's confidence: when the booking is Maybe, its held stock is not counted as spoken for (Mason chose this over always counting held stock). Mason accepts the resulting gap, where a Firm need elsewhere can look covered by stock held for a Maybe booking.

## 2026-11-18 — Purchasing plan: booking lines in a unit that no longer matches stock are set aside (Bookings PR 1b, #1971)

**Decision (Mason, in chat, 2026-11-18).** A booking line saved in a unit that no longer matches the product's stock unit is listed only under Check units in `get_purchasing_plan`: it is not counted as demand, absorbs no order or job draw, and does not stand in for its booking's crop-program hold (which then counts). Chosen over accepting the gap, after Luna raised HIGHs on how such lines interacted with draws and holds (third round on that mechanism). Live had 0 such lines on 2026-11-18; screens do not allow a stock-unit change on a saved product.
## 2026-11-18 — #1940 may have a sixth Sol round; Mason accepts the missing-stock-row deadlock

**Decision (Mason, in chat, 2026-11-18: "Yes, do that").** PR #1940 (inventory cleanup KI-161/150/163) may have one more Sol round (round 6 as the counter reads it). Sol round 5 found 3 HIGHs. Mason accepts the first two as a business non-issue: two delivery or job completions sharing two products that have never had a Main Warehouse stock row, listed in opposite order, can still deadlock. Postgres cancels one, nothing is half-saved, it is retried, and it already happens today; this PR fixes the common case (rows exist). The third (the rollback rounding saved 4-place counts) is fixed.
**Why:** the stock-lock mechanism has produced a new HIGH in three rounds, so per the contract it stops being patched; the rare case fails safely.
**What it does:** unlocks one Sol review of the new head. If that review raises only the accepted deadlock case, it goes through the `accept <code>` owner-acceptance step; any other finding stops the merge. It still needs green checks before it merges into `staging`.

## 2026-11-18 — #1940 may have one more Sol round

**Decision (Mason, in chat, 2026-11-18: "Yes, one more round").** PR #1940 (inventory cleanup KI-161/150/163) may have one more Sol round (round 5 as the counter reads it).
**Why:** since the last round the branch merged current `staging`, gave its migration a new stamp (`20270126110000`), locks the order line `FOR UPDATE` so two follow-up deliveries queue, and its rollback narrows the cycle-count columns back to 2 places; the prover passes.
**What it does:** unlocks one Sol review of the new head. Every other gate is unchanged: it still needs a clean Sol review and green checks before it merges into `staging`.
## 2026-11-18 — Codex Sol and Astra move to the 6.2 models

**Decision (Mason):** use `gpt-6.2-sol` and `gpt-6.2-astra` instead of the older Sol and Astra. The Sol ship gate, every guard that checks a Sol proof, the scripts and the skills all move together; Luna stays `gpt-6-luna` (no 6.2 Luna exists for this account, probed 2026-11-18).
**What this forbids/implies:** a `gpt-6-sol` proof no longer satisfies any gate; open PRs re-run Sol after this lands. No validator accepts both models during the switch. This replaces the 2026-11-06 "wait for a side-by-side" note on moving Sol.

## 2026-11-18 — #1946 (KI-81): a blend ticket's own grower falls back to their own quote

**Decision (Mason, in chat, 2026-11-18: "Yes, price the owner from their own quote").** Answering Taha's second re-review of PR #1946: when the job's quote gives no usable price for a product (no job quote, or it is declined, expired, unsent or does not list the product), the ticket's own grower is priced from their own sent, valid quote, as every other grower and the field-application invoices are; a usable job-quote price still wins.
**What it does:** where the job's quote gives no usable price, the owner is priced by the same own-quote rules a field-application invoice uses. A usable job-quote price still wins on the blend ticket, so the two paths can bill the owner differently when the job's quote is not on the owner's field.
**Supersedes:** the owner part of "2026-11-18 — #1946 (KI-81): blend-ticket invoices follow the same quote rules" (the owner billed their list price when the job's quote gave no price).

## 2026-11-18 — #1946 (KI-81): a blend co-owner is priced from their own quote

**Decision (Mason, in chat, 2026-11-18: "Yes, use B's quote").** Answering Taha's re-review of PR #1946: on a blend ticket, a grower who does not own the job's quote is priced from their own sent, valid quote, as a field-application invoice prices them, else their list price.
**What it does:** a co-owner is priced by the same own-quote rules a field-application invoice uses.
**Supersedes:** in "2026-11-18 — #1946 (KI-81): blend-ticket invoices follow the same quote rules", the rule that every other grower on the ticket bills their list price.

## 2026-11-18 — #1946 (KI-81): blend-ticket invoices follow the same quote rules

**Decision (Mason, in chat, 2026-11-18: "Yes, same rules").** Answering Taha's review of PR #1946: a blend-ticket invoice follows decisions "Own quote only", "Sent + not expired" and "Valid + written before". The job's quote prices a blend line only for the grower who owns it, and only if it was sent, written on or before the application date and not expired by it; every other grower on the ticket bills their list price. This replaces the earlier blend rule that billed the job's quote price (draft quotes included) to every grower on the ticket.
**What it does:** the blend invoice stops giving one grower's quote price to another grower on a shared field, and stops billing from a declined, expired, never-sent or later-written quote. "Stop, type the price" still applies. Every other gate is unchanged.

## 2026-11-17 — #1946 (KI-81): each grower on a split bill records their own price source

**Decision (Mason, in chat, 2026-11-17: "Each records its own").** On PR #1946, when one grower on a split field-application bill pays their own quoted price and another pays the price list, each grower's invoice line and line share record that grower's own price source ('quoted' or 'tier'), not the largest-share grower's.
**What it does:** follows from his earlier "Own quote only" rule; the split save keeps a per-grower source next to the per-grower price. Amounts are unchanged. Every other gate is unchanged.
## 2026-11-18 — #1879 may have one more Sol round

**Decision (Mason, in chat, 2026-11-18: "Yes, one more round").** PR #1879 (brand quantities on paperwork) may have one more Sol round (round 6 as the counter reads it).
**Why:** the new head only merges current `staging` into the branch, with no change to the PR's own code; Sol now reviews it against `origin/staging`.
**What it does:** unlocks one Sol review of the new head. Every other gate is unchanged: it still needs a clean Sol review and green checks before it merges into `staging`.

## 2026-11-17 — #1879 and #1940 may have one more Sol round each

**Decision (Mason, in chat, 2026-11-17: "Yes, confirmed").** PR #1879 (brand quantities on paperwork) and PR #1940 (inventory cleanup KI-161/150/163) may each have one more Sol round (round 21 and round 20 as the counter reads them).
**Why:** both were clean at Sol before; the new heads only merge current `staging` (which brought the npm audit exception from #1941) plus this entry, with no change to either PR's own code.
**What it does:** unlocks one Sol review of each PR's new head. Every other gate is unchanged: each still needs a clean Sol review and green checks before it merges into `staging`.
## 2026-11-18 — #1947: Mason owner-accepted 3 Sol finding(s) at `3d71a5c062fc`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1947 at `3d71a5c062fc` (base `29682a0332c0`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270125110000_save_quote_keeps_section_ids.sql:283`, text sha256 `6ca650a316f44b81` (the wording stays with the proof, not here)
  Mason's reason: direct expire (ref b619dec39703)
- Finding 2 (HIGH) at `supabase/migrations/20270125110000_save_quote_keeps_section_ids.sql:283`, text sha256 `45dc1781a05db83a` (the wording stays with the proof, not here)
  Mason's reason: convert to order (ref 5af7b46b5075)
- Finding 3 (HIGH) at `supabase/migrations/20270125110000_save_quote_keeps_section_ids.sql:413`, text sha256 `eac6dcda4077433e` (the wording stays with the proof, not here)
  Mason's reason: direct customer change (ref b4e55c1c42c2)

## 2026-11-18 — Bookings with a spray job: needed-by date locked, booked price kept (#1947)

**Decision (Mason, in chat, 2026-11-18, answering Sol round 5 on PR #1947).**
- A section with a live spray job now keeps its needed-by date too. Draws are allocated to booking lines by needed-by date first, so re-dating the job's section could credit the job's product to another section and drop that section's real need. To change the date, change the job's own date or cancel the job first. This replaces the 2026-11-17 rule that the date may change; the name and notes still may.
- A section with a live spray job keeps its stored line prices on a draft booking too, so a catalog price change cannot block an unrelated save. The job and invoices stay at what was booked.
- Direct status updates that skip the save screen: accepted again as a business non-issue, with the database-level guard as a follow-up PR (same answer as Sol round 4).

## 2026-11-18 — #1947: Mason owner-accepted 3 Sol finding(s) at `5ae3ac5ae2a1`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-18).** Sol's review of PR #1947 at `5ae3ac5ae2a1` (base `e0513c039664`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270124100000_save_quote_keeps_section_ids.sql:408`, text sha256 `6b651be2d534d26a` (the wording stays with the proof, not here)
  Mason's reason: this cannot happen in our business (ref 67c08159f5fe)
- Finding 2 (HIGH) at `supabase/migrations/20270124100000_save_quote_keeps_section_ids.sql:281`, text sha256 `08dcd0576823f9e1` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 721b16345165)
- Finding 3 (HIGH) at `supabase/migrations/20270124100000_save_quote_keeps_section_ids.sql:433`, text sha256 `6de210e7c7e47c0e` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 9c35e45c14ff)

## 2026-11-17 — Bookings with a spray job: section edits warn, accept/decline/expire blocked

**Decision (Mason, in chat, 2026-11-17, answering Sol round 3 on Bookings Phase A PR 1a).**
- A section a spray job was scheduled from may still get a new name, notes or needed-by date. The save goes through and the booking warns that the job keeps its own copy, so change those on the job too (warn, not block).
- A booking with a spray job that is not cancelled (scheduled, in progress, completed or invoiced) cannot be marked accepted, declined or expired; cancel the job first (`BOOKING_HAS_JOB`). Widened by Mason after Sol round 3 on the PR: expiring dropped the job's booking draw, and accepting after a completed job left a booking that cannot become a sale order.
- The section's products, quantities, prices, line order, place and field stay locked while the job is live (Sol rounds 1-2).
## 2026-11-17 — RT-3 first rate review: Mason's rules

**Decision (Mason, in chat, 2026-11-17).** Approve today's per-acre rate as the quoting default where it matches the label text or there is no per-acre text; treat loose notes like "1-2pt" as per acre; seed treatments get no per-acre default; per-ton and per-gallon products wait for label data; Piksi Dust Plus is 18 g per acre and Smart Choice 15G is 1.8 lb per acre. Saved on live: 670 rates approved, 361 products with an approved default, 14 with none, 7 needing label data, 14 held for him (listed in `docs/changelog.d/2026-11-17-rt1-derivation-run.md`). Nothing quotes from these until RT-4.
Later the same day Mason settled the 14 held: today's rate kept on the 9 that differ from the label; Verdict 14 oz (corn); PeKacid 4 oz per acre with a label of 1-4 lb per 100 gal solution; Autumn Super 51 WDG and Cimarron Plus no default; Piksi Dust Infurrow needs label data. Every active product with rates now has a decision.

## 2026-11-17 — RT-1 draft rates derived on live

**Decision (Mason, in chat in the RT-1 run session, 2026-11-17: "Yes, run it").** Run `derive_draft_product_rates` once on live for the 413 active product parents, from Mason's admin login. Result: 714 draft rows on 396 parents and 181 notes; no product, parent, quote or invoice changed. The drafts are used nowhere until RT-4. Next: Mason reviews them in the rate review workbook (RT-3), then the rate lock and RT-4. Details: `docs/changelog.d/2026-11-17-rt1-derivation-run.md`.

## 2026-11-17 — CMP-2 plan approved with one change: the generic build is always the yardstick

**Decision (Mason, in chat, 2026-11-17):** after a chunk-by-chunk re-review of the CMP-2 plan (grand plan Stage 5), Mason chose "Approve with that change". This lifts the 2026-11-11 hold below. He confirmed the scope and build order, the shared generic reference set and the Halex GT test, search by ingredient and mode of action, the equivalence warnings, the selling price and admin cost modes with admin-only profit, the missing-data and incomplete-row rules, and the many-products/category view.
**The change:** "i want the generic built to always be what brand name is pegged agsint, if it is not a saving thenit needs to be red and say not saving to buid". So every row reads one way: generic build total G against brand (premix) price B. When G < B it shows "Build saves $(B − G)/acre", with the percent taken off the brand price: (B − G) / B × 100 (Mason chose "20% off brand price" for $10 brand against an $8 build). When G ≥ B the row is red and says "Not a saving to build", with the dollar difference. The plan's reverse "premix discount versus the generic benchmark" percent is dropped. The same rule applies in admin Cost mode.
**Editing on the screen (Mason, same day):** asked which numbers he can type over, he chose only "Rate per acre". For what happens to an edit, he chose "What-if only": everything recalculates on screen, the row is marked "edited" with a reset, and nothing changes the catalog, quotes or saved rates. Prices and product strengths always come from the database.
**What this forbids/implies:** CMP-2 may now get a build sheet and build, but only in its planned place: after its required data, RT-4 trusted rates, relevant use guidance and MOA-1. Approving the plan does not start a build. CLN-2 still follows CMP-2, and dropping `ingredient_map` still needs Mason's approval as a destructive change.
## 2026-11-17 — Product Master waiting items: Mason's answers

**Decision (Mason, in chat, 2026-11-17, decision session).** Live check that day: 0 `product_rates` rows, 0 `active_ingredients`.
- **RT-4:** run the RT-1 derivation now (drafts only; nothing reads them until RT-4), in its own session with a before/after live check; Mason reviews the drafts soon in the rate review workbook, then the rate lock and RT-4 follow.
- **CMP-2:** still on hold; Mason re-reviews the plan in a dedicated review session, which records his call. The 2026-11-11 hold stands until then.
- **MOA-1 bulk load (build sheet §3.6):** approach approved; Mason's yes on the actual list comes later, after ingredients exist.
- **CLN-1:** stays waiting until Stages 2 and 4 land; the column drop still needs Mason's yes at the time.
- **FAM-1, RET-1, IMG-1:** still "later". **BLK-1b / costing foundation:** stays parked.
- **KI-81:** fix now; Claude builds it (PR to `staging`, real-schema proof), checked against Taha's open #1576.
- **#1879:** update onto current `staging` (keep Taha's #1873 invoice layout) and land it; it is Mason's PR, not Taha's.
## 2026-11-17 — Bookings plan settled; applicator auto-invoicing is ON HOLD (do not start)

**Decision (Mason, in chat, 2026-11-17: "lets not do phase c the auto invoice put that section on hold for our big field application redisgn in futre"; "make sure we dont start the auto bill feature").**
- The bookings plan is settled: Phase A (`docs/plans/2026-11-17-bookings-phase-a-CONTRACT.md`), then Phase B, then Prepay (`docs/plans/2026-11-17-bookings-phases-B-C-prepay-PLAN.md`, v3).
- **Do not build Phase C**: applicator job completion automatically creating invoices (D7 in the plan). It waits for the future field-application redesign. Its notes in the plan are input to that redesign only. Do not add, enable or extend any automatic invoice on job completion, and do not change `auto_draft_invoice_on_job_completion` or the job-completion invoicing path as part of the bookings work.
- Linked prepay keeps a booking's prices locked even after the money is spent on other charges, until the prepay is refunded or voided.

## 2026-11-17 — #1896: Mason owner-accepted 4 Sol finding(s) at `ed0ec3c3c777`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-17).** Sol's review of PR #1896 at `ed0ec3c3c777` (base `1e55ea03914d`) found 4 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270121110000_line_unit_is_stock_unit.sql:210`, text sha256 `a609e6a0d8dab94d` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref f6739a057a25)
- Finding 2 (HIGH) at `supabase/migrations/20270121110000_line_unit_is_stock_unit.sql:99`, text sha256 `f05f49a2ae86361c` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref eb0bd91e4cc8)
- Finding 3 (HIGH) at `supabase/migrations/20270121110000_line_unit_is_stock_unit.sql:408`, text sha256 `a4174337960920ab` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 8078485c8694)
- Finding 4 (HIGH) at `supabase/migrations/20270121110000_line_unit_is_stock_unit.sql:110`, text sha256 `f6c999aae98c965d` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 2009768e08d2)

## 2026-11-17 — #1917 and #1918 (USE-2) may have up to 18 Sol rounds

**Decision (Mason, in chat, 2026-11-17: "Yes, up to 18").** PR #1917 (USE-2 product page) and PR #1918 (quote line note) may each have Sol rounds up to 18, as the round counter counts them (it includes the #1916 database rounds both branches carry).
**What it does:** lifts the round cap on these two PRs from 12 to 18. Every other gate is unchanged: each PR still needs a clean Sol review of its head and green checks before it merges into `staging`.
## 2026-11-17 — #1896: Mason owner-accepted 2 Sol finding(s) at `1c08e3abe834`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-17).** Sol's review of PR #1896 at `1c08e3abe834` (base `02a49d27f149`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `supabase/migrations/20270121110000_line_unit_is_stock_unit.sql:99`, text sha256 `b9746ccf1d276151` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business) (ref 78f14b686f57)
- Finding 2 (HIGH) at `supabase/migrations/20270121110000_line_unit_is_stock_unit.sql:210`, text sha256 `dec3f100d24f4e6b` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 8ba0fe74d7fc)

## 2026-11-17 — A Sol round is a distinct head: reruns of one commit count once (#1929)

**Decision (Mason, in chat, 2026-11-17: "count distinct heads once for 1929").** The Sol round count for a branch is the number of distinct branch commits Sol has run on, not the number of runs.
**What it does:** `scripts/write-codex-push-proof.mjs` counts each reviewed head once; re-running Sol on a head already in the round ledger keeps that head's round number. The round-5 stop and its decision-log unlock are unchanged.

## 2026-11-17 — More review rounds for #1880

**Decision (Mason, in chat, 2026-11-17: "i approve up to 7 rounds on 1880 today").** Mason allowed PR #1880 (priority integrity follow-ups) up to seven Sol rounds in total, renewing his 2026-11-16 decision for the new day.
**Why:** the earlier repeat findings came from merging a fast-moving `staging` (restamps and merge conflicts), not from one design problem coming back.
## 2026-11-17 — #1916, #1917 and #1918 (USE-2) may have up to 12 Sol rounds

**Decision (Mason, in chat, 2026-11-17: "Yes, up to 12").** PR #1916 (USE-2 database), PR #1917 (product page) and PR #1918 (quote line note) may each have Sol rounds up to 12.
**What it does:** lifts the round cap on these three PRs from 7 to 12. Every other gate is unchanged: each PR still needs a clean Sol review of its head and green checks before it merges into `staging`.

## 2026-11-16 — #1916, #1917 and #1918 (USE-2) may have up to 7 Sol rounds

**Decision (Mason, in chat, 2026-11-16: "i approve all these landing and migrations tonight").** PR #1916 (USE-2 database), PR #1917 (product page) and PR #1918 (quote line note) may each have Sol rounds 5 through 7.
**What it does:** lifts the round cap on these three PRs to 7. Every other gate is unchanged: each PR still needs a clean Sol review of its head and green checks before it merges into `staging`.
## 2026-11-17 — #1895 may have Sol rounds 5 and 6

**Decision (Mason, in chat, 2026-11-17: "I approve up to 6 rounds before parking for the night"; on the rounding finding he chose "Refuse if off >$0.50").** PR #1895 (grower-share cost in the sold unit) may have Sol rounds 5 and 6. Its last Sol HIGH was that a quantity stored to 4 decimals could book a grower-share cost far from the exact cost; the database now refuses such a line when the booked cost would differ from the exact cost by more than 50 cents (`FIELD_APP_GROWER_SHARE_ROUNDING`). The billed line's rounding stays with #1926.
**Why:** the round count includes runs on heads that staging merges and restamps replaced; Mason chose to keep going for the night rather than park.
**What this forbids/implies:** no Sol round past 6 on #1895; a new BLOCKER/HIGH in round 6 parks the PR for Mason.

## 2026-11-17 — #1897 may have Sol rounds 5 and 6

**Decision (Mason, in chat, 2026-11-17: "I approve up to 6 rounds before parking for the night").** PR #1897 (stock history integrity: one open count per stock row) may have Sol rounds 5 and 6. Rounds 3 and 4 each found a different gap in who may write the stock-count tables directly (reversing a count while a newer count holds its stock row; deleting a completed count), and each was closed in the database: counts now change only through the count screen's actions (start, add a line, save a line, complete, cancel, reverse).
**Why:** each gap was a missing database guard on the same two tables, closed rather than worked around; Mason chose to keep going for the night rather than park.
**What this forbids/implies:** no Sol round past 6 on #1897; a new BLOCKER/HIGH in round 6 parks the PR for Mason.

## 2026-11-16 — #1878 and #1880 may have up to 7 Sol rounds after staging moved under them

**Decision (Mason, in chat, 2026-11-16: "i approve up to 7 rounds").** PR #1878 (priority schema types) and PR #1880 (priority integrity follow-ups) may each have Sol rounds 5 through 7. Their latest Sol findings came from merging a fast-moving `staging` (a duplicated generated type after #1885 landed, and staging migrations newer than the candidate), not from one design mechanism coming back.
**Why:** the round cap exists to stop patching a recurring design problem; here the repeats were merge drift, so there is no business trade-off to remove.
**What this forbids/implies:** no round past 7 on either PR; a BLOCKER/HIGH that is a new design problem still stops the PR for Mason.

## 2026-11-14 — Inactive rate history supports explicit cleanup

**Decision (Mason, in chat).** Include inactive product groups' existing rates in review and preserve their approvals until explicitly changed. Inactive history supports sending an approved rate back to draft, deleting a draft and clearing a review decision. It does not support fresh approval, value edits or new review decisions. Keep accepting older half-filled rate workbooks under all existing identity and server safeguards.

**Why.** An inactive group can be the historical source left after its last product size moves. Its old rates should remain visible for deliberate cleanup without becoming work required for the active groups' future rate cutover.

**Operative rule.** Active readiness totals and live-rate readers retain their existing scope. The new download explicitly requests inactive history; old no-argument downloads remain active-only. PostgreSQL checks current group activity under the existing locks. Proposal: `docs/plans/2026-11-14-inactive-rate-review-CONTRACT.md`, issue #1814. Candidate only; no apply, merge or deployment.

Last verified: 2026-10-29. Adding an entry does not change this date.
Update triggers: when an architectural/policy/business decision is made or reversed, add a NEW file in `docs/manual/decision-log.d/` (one per entry; see its README), not here (2026-11-22). This file stays as the history; the owner-accept `--log` entry is the one thing still written here.

An ADR-style ("Architecture Decision Record") running log so future agents don't re-litigate
settled calls. Newest first, roughly — a few entries from the same week sit slightly out of date
order, so search by date and title rather than position. Each entry is a decision, why it was made, and the operative
rule it implies. This is a log of outcomes, not a design doc — see the cited source for detail.
Correct or reverse a decision with a new entry that names the one it supersedes; this file merges
with git's union driver, so two rewrites of one old entry would both survive a merge.

## 2026-11-17 — #1896 gets a sixth Sol round

**Decision (Mason, in session, 2026-11-17: "Allow round 6"):** Sol rounds 4 and 5 on #1896 timed out before giving a verdict, so they produced no findings. One more full Sol review of the current head is allowed.

**Decision (Mason, in session, 2026-11-17: "Accept and land"):** Sol round 6 raised three HIGH edge cases (a no-unit product quoted as `Ea`, a voided delivery reopening an old-unit order line, an alias-spelled PO line receiving without a cost snapshot). #1896 lands with them open as KI-166, KI-167 and KI-168, accepted through the owner-accept flow on the final reviewed head. #1896 also takes the Sol review needed after it is renumbered above #1897/#1895.

## 2026-11-16 — Old wrong-unit PO lines are cleaned up; a stock unit cannot change while stock is on hand (#1896)

**Decision (Mason, in session, 2026-11-16: "1. clean up old lines 2. do strict fix for changing units stocked moving forward"):** after Sol's round-2 HIGHs on #1896, (1) every purchase-order line left in a unit other than its product's stock unit is relabelled by the reviewed data correction (only Treaty Extra's received "oz" line on PO-2026-0011 remained), and (2) a product's stock unit cannot change while any of its stock rows holds a quantity.
**Why:** undoing a receipt on an old wrong-unit line would reopen it and count "on order" in the wrong unit; a unit change under existing stock would silently re-read the count in the new unit.
**What this forbids/implies:** no PO line of any status may stay in a non-stock unit (the rules migration's postflight refuses); a PO line is re-checked whenever its outstanding amount rises; a stock-unit change needs the stock at zero or converted first.
**Round limit (Mason, in session, 2026-11-16: "Option A" then, after Luna's round-4 HIGHs, "Yes, one last round"):** the lock also holds every stock row of the product (on-order counts as stock), a first stock unit counts as a change, a stock unit cannot be cleared, every stock row (empty ones too) must carry the product's stock unit, and a stock row holding stock cannot move to another product. One last round only: a further new BLOCKER/HIGH on this lock parks #1896 for Mason. Undoing a receipt on a fully received line after a later unit change is refused on purpose (it would count the old unit as the new one).
**Ship with a logged gap (Mason, in session, 2026-11-16: "Ship, log the gap"):** whole-branch Luna then found a cycle count opened before a unit change could finish in the new unit. Saved-product unit changes are refused by the setup guard today, so #1896 ships and the gap is KI-165, to close before unit changes are ever allowed.

## 2026-11-14 — Voiding an invoice reverses its write-offs automatically (KI-99)

**Decision (Mason, in session, 2026-11-14: "Auto-reverse it", over refusing the void until the write-off is reversed by hand).** Voiding a posted, overdue or paid invoice marks each of its active write-offs reversed in the same step, recorded like a manual reversal (who, when, reason naming the void).
**Why:** a voided invoice's write-off otherwise stayed active and showed on the customer statement as an unexplained credit; void already undoes applied credits and prepay the same way.
**What this forbids/implies:** each write-off's Chicago booking month must be open, as for a manual reversal; a closed month refuses the whole void. Built in `20270116100000_ki99_void_reverses_write_offs.sql`.
## 2026-11-14 — MOA alternate spellings are refused

**Decision (Mason, 2026-11-14: "CAS optional with warning; refuse alternate MOA spelling.").** If a mode-of-action group is already active under one spelling, a save using another spelling for the same group must refuse; replacing it is a two-save retirement then addition.
**Why:** official codes can use different zero-padding by scheme, and a save must not silently replace a stored spelling or substitute an alternate submitted spelling. The comparison-only product summary may fold equivalent groups using an existing source spelling, as specified in the contract.
**What this forbids/implies:** compare equivalent codes for duplicates and matching, but preserve stored/requested spelling and refuse an active alternate spelling before any write.
## 2026-11-14 — Rate Review unanswered-save recovery (#1829)

**Decision (Mason, 2026-11-14):** after any unanswered Rate Review save, an admin may check a fresh workbook and explicitly clear the reminder; no attempt count or expiry threshold is required. This supersedes the 2026-11-13 Rate Review follow-up contract's narrower hand-check exit, which appeared only on expiry, a missing record, or an unsafe/refused receipt.
**Why:** a save can remain unanswered indefinitely, so tying recovery to a number of replies could strand the admin.
**What this forbids/implies:** keep the exact saved key and 24-hour receipt window for retries; require a fresh-workbook check and explicit confirmation before clearing. An old request may still finish.
## 2026-11-13 — "MG" means milligrams; the Powder Keg seed treatments are sold by the each (KI-136, KI-137)

**Decision (Mason, in session, 2026-11-13, answering the Product Master review's D-1 and D-2).** (1) The "MG" stock/rate unit on the two jar products means milligrams, so the conversion table is right. The open PO line ordering one of them as 9,000 "Dry oz" (5 jars × 1,800 MG) has the right quantity and the wrong unit label. (2) Powder Keg Corn and Powder Keg Soybeans are sold by the each at their current prices.
**Why:** these are the real sale and stock units; the units fix (To-Do 0.17 step 1) needed them before it could be planned.
**What this forbids/implies:** do not change the MG unit. Correct that PO line's label before it is received. Change both Powder Keg products' stock and rate unit to Ea through a reviewed migration; on-hand is 0, so no stock conversion. To-Do decision 24 is answered.

## 2026-11-13 — Commission counts in profit when invoiced, is paid to the rep only when the customer pays, pro rata (KI-154)

**Decision (Mason, in session, 2026-11-13: "ok make sure that is in our docs", accepting the recommendation of: profit report = invoiced, rep's payout = customer paid, and a partial customer payment releases the matching share of commission).** Three rules: (1) a commission counts against profit (Bottom Line P&L, Monthly Summary) in the period its sale is invoiced, split by the share billed (entry below); (2) a commission becomes payable to the rep only once the customer has paid for that sale (confirms the 2026-11-09 decision in CRX Notes, "commission after discount"); (3) a partial customer payment makes the same share of that sale's commission payable; the rest waits for the rest of the money.
**Why:** revenue is reported when invoiced, so counting commission on a paid basis would put the sale and its commission in different months; paying the rep only from collected money means a written-off bill never pays commission and nothing has to be clawed back.
**What this forbids/implies:** the payout must check customer payment per sale and limit each commission to the paid share (not built: KI-154, To-Do 8.5); the P&L must not switch commissions to a paid basis. Returns and credits still claw back under KI-13.

## 2026-11-13 — A partly billed sale's commission is split by the share billed in each period (KI-125)

**Decision (Mason, in session, 2026-11-13: "Split by share billed").** Refines 2026-11-10 (To-Do decision 15): when an order is billed across more than one period, Bottom Line P&L and Monthly Summary subtract only the share of its commission that matches the share of the order billed in that period (a quarter billed in December puts a quarter of the commission in December).
**Why:** the 2026-11-10 rule, read literally, put the whole commission in the first period with any CRX invoice ([2026-11-11 business logic review](../audits/2026-11-11-business-logic-review.md), finding 2).
**What this forbids/implies:** the KI-125 fix must match commission to invoiced share, not to whether an invoice exists. Not built; recorded for future work only.

## 2026-11-12 — #1848: Mason owner-accepted 1 Sol finding(s) at `1e248aee5e30`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1848 at `1e248aee5e30` (base `258bd096be8f`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (BLOCKER) at `CANDIDATE_SNAPSHOT/supabase/migrations/20270109100000_delivery_receipt_brands.sql:104`, text sha256 `2a0980c05f230dbc` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref bb09d35ddd4d)

## 2026-11-12 — #1844: Mason owner-accepted 1 Sol finding(s) at `b9df7ab46525`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1844 at `b9df7ab46525` (base `9c63dfc52f9f`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/lib/epaRegistrationStatus.ts:34`, text sha256 `8645bc5565107be0` (the wording stays with the proof, not here)
  Mason's reason: this cannot happen in our business (ref 22f926bda5c3)

## 2026-11-12 — #1844 (cancelled-registration banner): a shown warning stays until the page reloads

**Decision (Mason, 2026-11-12, in chat: "Yes, keep it").** On PR #1844, once the product page has shown a cancelled EPA registration (the product's own number or a brand's), that warning and the brand row's mark stay until the page is reloaded or another product is opened, even if a later check fails or no longer covers that number. A failed or unfinished check adds the "could not check" notice beside the red warning; it never replaces it.
**Why:** the warning exists to warn loudly (selling is never blocked), so information already confirmed must not disappear because a later read failed. Sol rounds 1, 2 and 4 each found a new case in how the banner handled checks that failed or had not finished.
**What this forbids/implies:** `useStickyCancellations` in `src/lib/epaRegistrationStatus.ts` keeps each shown cancellation per product for the page session. Clearing a shown warning before reload needs a new Mason decision.
## 2026-11-12 — #1848: Mason owner-accepted 3 Sol finding(s) at `07f3fca34460`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1848 at `07f3fca34460` (base `9c63dfc52f9f`) found 3 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (BLOCKER) at `supabase/migrations/20270109100000_delivery_receipt_brands.sql:104`, text sha256 `730738816390b32f` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref bd909543f1b3)
- Finding 2 (HIGH) at `src/lib/invoiceBrandWarnings.ts:85`, text sha256 `6212d3b8de7535b8` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 4632ae22123b)
- Finding 3 (HIGH) at `src/lib/invoiceBrandWarnings.ts:61`, text sha256 `02703d0f85ba3885` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref 9676e1c15a8a)

## 2026-11-12 — #1848: Mason owner-accepted 1 Sol finding(s) at `3657639bbb62`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1848 at `3657639bbb62` (base `f52b9a05acec`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `CANDIDATE_SNAPSHOT/src/lib/invoiceBrandWarnings.ts:85`, text sha256 `d04464577f300d52` (the wording stays with the proof, not here)
  Mason's reason: deliveries are not in use yet and Sales to check still lists the line (ref 3747e8e82666)
## 2026-11-12 — #1840: Mason owner-accepted 1 Sol finding(s) at `de529580591b`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1840 at `de529580591b` (base `8b6c3281c24c`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue; they are left unfixed.
- Finding 1 (HIGH) at `src/components/deliveries/CorrectBrandsModal.tsx:94`, text sha256 `2cf94e722dd4660e` (the wording stays with the proof, not here)
  Mason's reason: brand retuurns to review list, office relinks (ref 775f98f6999f)

## 2026-11-12 — #1840 (B-2 brand screens): an unconfirmed brand step still completes, flagged for the office

**Decision (Mason, 2026-11-12, in chat: "Yes, warn and flag later").** On PR #1840, when the delivery screens cannot confirm the brand picks at completion (the brand list did not load, or a choice was left out, refused by the database, failed to save, or overtaken by someone else's save), the delivery still completes and the driver is warned. The completion is recorded as picks not confirmed, so every picked line lands on the office's Deliveries missing brands list.
**Why:** brands never block a delivery (Mason, 2026-11-09). Sol rounds 1, 3 and 4 each found another way a brand problem at completion either blocked the completion or left a wrong brand unflagged.
**What this forbids/implies:** `saveForCompletion` in `src/components/deliveries/useDeliveryBrands.ts` sends the loaded brand seq only when every choice on screen was saved. Otherwise it sends `BRANDS_NOT_CONFIRMED` (-1), which `complete_delivery` records as `picks_confirmed: false` (20270104120000). Refusing a completion over brands needs a new Mason decision. Completion never waits on brands either (Sol round 5, applying this same decision): a brand list still loading, a Save brands still in flight, or a completion brand save with no reply within 10 seconds all complete as not confirmed.

## 2026-11-12 — #1825 (B-1b invoice brands): every brand problem shows on Sales to check

**Decision (Mason, 2026-11-11 late evening, in chat: "Yes, always show").** On PR #1825, every branded invoice line whose brands do not add up, no longer match the picks, have no brand recorded, or whose payers changed is listed on Sales to check, whether or not anything on it looks restricted use. This replaces the filter that listed those lines only where a record might be owed.
**Why:** brands never block a sale, a delivery or a posting, so a few extra lines to check cost little; a filter that guesses what is restricted can hide a restricted sale. Sol rounds 1, 3, 4 and 5 each found a new case where deciding restricted use for a brand line went wrong.
**What this forbids/implies:** `get_epa_sales_to_check` in `20270106110000_invoice_brands_rup.sql` lists the line-level brand reasons with no restricted-use filter. Hiding brand problems on unrestricted products again needs a new Mason decision.

## 2026-11-11 — #1825 (B-1b invoice brands): a brand's own restricted-use tick counts

**Decision (Mason, 2026-11-11, in chat: "Yes, any tick counts").** A brand ticked restricted use on its own brand row makes that brand's sale restricted, as the product's tick does, even when the registration of its EPA number says No. This answers Sol round 4's HIGH on PR #1825.
**Why:** any Yes already makes a sale restricted (Mason, 2026-11-10); counting the brand's tick can only add a record, never miss one. Sol rounds 1, 3 and 4 kept returning to what decides restricted use for a brand line, so the rule is settled here rather than patched again.
**What this forbids/implies:** `20270106110000_invoice_brands_rup.sql` reads the tick live from the pick's brand row when a brand's sale is captured (never stored in the invoice's brand copy, so a tick change never makes a draft stale) and on Sales to check. Ignoring a brand's tick after the registration switch-on needs a new Mason decision.

## 2026-11-12 — #1731: Mason owner-accepted 1 Sol finding(s) at `2d312b756cf4`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1731 at `2d312b756cf4` (base `a4f37aed7913`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (BLOCKER) at `docs/manual/DECISION_LOG.md:20`, text sha256 `9a61f50f511ffd2f` (the wording stays with the proof, not here)
  Mason's reason: this cannot happen (ref d1a70a9e249f)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-12 — #1731: the quick-delivery unit rule stays; the PR lands (KI-76)

**Decision (Mason, in chat, 2026-11-12: "Yes, keep it"):** a quick-delivery line keeps recording its product's own unit, as decided on 2026-11-10, and #1731 is merged now that `20270106100000` is live.
**Why:** the app's quick-delivery screen always sends the product's unit, and no quick delivery has been recorded live.

## 2026-11-11 — #1731: Mason owner-accepted 2 Sol finding(s) at `53f376a556db`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1731 at `53f376a556db` (base `11ea9ce0c24e`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `supabase/migrations/20270106100000_blank_unit_fill_and_post_refusal.sql:283`, text sha256 `fc91aa9d83feaa27` (the wording stays with the proof, not here)
  Mason's reason: this cannot happen in our buisness (ref 9741c7ce503f)
- Finding 2 (HIGH) at `supabase/migrations/20270106100000_blank_unit_fill_and_post_refusal.sql:227`, text sha256 `b91a5b074e4b2e15` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our business (ref abe447cbbba5)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-11 — #1731: Mason owner-accepted 2 Sol finding(s) at `9554792cbe99`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1731 at `9554792cbe99` (base `a9864de8dfb1`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `supabase/migrations/20270106100000_blank_unit_fill_and_post_refusal.sql:284`, text sha256 `1b370274f50ba11a` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our buisnes (ref c9ddd013792d)
- Finding 2 (HIGH) at `supabase/migrations/20270106100000_blank_unit_fill_and_post_refusal.sql:227`, text sha256 `dc584e8216ceea93` (the wording stays with the proof, not here)
  Mason's reason: old lines with empty-text units had 0 live rows; fixing them needs a backfill I decide separately (ref d8d76c4660fa)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-11 — #1731 lands; quick-delivery edits keep their unit (KI-76)

**Decision (Mason, in chat, 2026-11-11: "Yes, land it"):** after Taha's review of #1731 ("fine to apply as written", two LOWs), land it. Then, after Sol round 5 (Mason: "Yes, do that"): an admin's direct edit of a quick-delivery line keeps the unit the line was recorded in unless the product changes (Taha's first LOW, fixed); the empty-text limit from 2026-11-10 stays as decided; Taha's second LOW is a follow-up under KI-76.
**Why:** the edit fix is one line and keeps the delivery, order and invoice units the same; the empty-text case had 0 live rows and fixing it needs a backfill.

## 2026-11-10 — Sale lines carry a unit; quick deliveries use the product's unit (KI-76, #1731, `20270106100000`)

**Decision (Mason, in chat, 2026-11-10: "Refuse every blank line", then "Yes, option A"):** a chemical-sale invoice is never posted with a product line that has no unit; a blank line unit is filled from the order line, else the product; a quick-delivery line always records its product's own unit, whatever unit the request names.
**Why:** a line with no unit could never get a return credit. Sol rounds 1 to 4 kept finding gaps in the product fallback; the quick-delivery lock removes the one where a request built outside the app records one unit on the delivery and another on the invoice.
**Accepted limit:** an old order line and invoice line that both hold empty text (0 live on 2026-11-10) get the product unit on the invoice line, so their return is refused. Changing it needs the order line written (a backfill Mason decides).
## 2026-11-12 — #1817: Mason owner-accepted 2 Sol finding(s) at `bf082cbf3764`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1817 at `bf082cbf3764` (base `a4f37aed7913`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (BLOCKER) at `CANDIDATE_SNAPSHOT/docs/manual/DECISION_LOG.md:15`, text sha256 `cf5d95cd4c8093ee` (the wording stays with the proof, not here)
  Mason's reason: this can’t happen in our buisness (ref 50bfea63360e)
- Finding 2 (HIGH) at `CANDIDATE_SNAPSHOT/src/lib/rateReviewWorkbook.ts:328`, text sha256 `feba3a841f05cc97` (the wording stays with the proof, not here)
  Mason's reason: this can't happen in our buisness (ref b7845a6c7ad3)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-12 — #1817: Mason owner-accepted 1 Sol finding(s) at `f0be509d06e0`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-12).** Sol's review of PR #1817 at `f0be509d06e0` (base `325707cb62f5`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `CANDIDATE_SNAPSHOT/src/components/products/RateReviewWorkbookModal.tsx:35`, text sha256 `7756a596af3002d3` (the wording stays with the proof, not here)
  Mason's reason: this cannot happen in our buisness (ref bd104087d7ef)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.
## 2026-11-11 — CMP-2 (rebuilt Brand vs Generic page) is on hold until Mason re-reviews its plan

**Decision (Mason, 2026-11-11):** he wants to re-review the CMP-2 plan "BEFORE ANY BUILD HAPPENS".
**Why:** CMP-2 is the last and largest product-comparison build; Mason wants to look at its plan again before any work starts.
**What this forbids/implies:** no CMP-2 build session, build sheet or code may start until Mason has re-reviewed the plan and approved it in chat. The hold is marked in `docs/plans/2026-10-29-product-GRAND-PLAN.md` (stage table, Stage 5 and section 8) and on To-Do row 2.12. CLN-2 (retire `ingredient_map`) waits with it, since it follows CMP-2. Lifting the hold needs a new entry here. **Lifted 2026-11-17** (entry above: approved with one change).

## 2026-11-11 — Resistance mode-of-action groups: shown on the product, later on quotes

**Decision (Mason, 2026-11-11):** "on the product setup when it pulls in and we set the active ingredients it keeps track of which FRAC groups that product contains, and have option in quotes page to select to show the active ingredients and FRAC mode of action to help growers decide."
**Why:** growers rotate chemistry to slow resistance; seeing each product's groups helps them choose.
**What this forbids/implies:** logged as two future items, neither scheduled. Mason said FRAC; the item covers the resistance mode-of-action group for every chemical type (FRAC for fungicides, HRAC/WSSA for herbicides, IRAC for insecticides). **Part A** (the product shows its groups, filled from its ingredients when actives come from the EPA lookup or the workbook) is MOA-1 in the grand plan, after DM-1b; Mason places it. **Part B** (an option on the quote page to show each line's actives and groups to the grower) is a To-Do "Later features" item and is held: Taha is working on the quote and chemical-sales screens, so no quote-screen file is touched until his UI PRs land.

## 2026-11-11 — #1808: deleting a delivery line with recorded brands stays allowed

**Decision (Mason, 2026-11-11):** "Keep allowing it." A delivery line that has brands recorded can still be deleted; the delete keeps a `line_removed` history entry and is never refused.
**Why:** brands never block delivery work (Mason, 2026-11-09). The only cost is a rare clash when a line is deleted at the same moment the delivery completes: the database cancels one of the two and that person retries. Nothing is lost or miscounted.
**What this forbids/implies:** the line-delete trigger in `20270104120000_delivery_brands.sql` keeps allowing the delete and accepts that rare retry; changing it to refuse the delete needs a new Mason decision.

## 2026-11-11 — Migration approval: only deletions wait for Mason ("All but deletions")

**Decision (Mason, in chat, 2026-11-11: "I should be able to pre authorize migration … I rely on testing and verification", then "All but deletions").** A migration that overwrites existing rows or changes who can access what no longer needs his `I approve` reply; it applies on the same two reviewer proofs, Sol proof and landing gate as any non-destructive migration. A migration that deletes data still needs his reply for that exact file, and so does one whose rewrite or access check crashed.
**Why:** he cannot read SQL, so his reply added a manual step without adding review; the reviewers and Sol are what judge the change. Deletions stay his because deleted data has no point-in-time recovery on this plan.
**What this forbids/implies:** supersedes "Routine auto, widening waits" (2026-09-26) and "Data rewrites wait" (2026-09-27) for migrations. Enforced by `ownerApprovalNeeded` in `.claude/hooks/migration-apply-lib.mjs`. Logins, secrets, billing and permission changes outside a reviewed migration still need his current yes.
**Residual risk accepted (Mason, in chat, 2026-11-11: "Land it as is"):** after three review rounds (security review, Luna, Codex P1 on PR #1799) each found a different hiding place for a delete inside a rewrite, all fixed and tested, Luna stopped further rounds. Mason chose to land rather than keep codes for rewrites, accepting that a new, unrecognised way of hiding a delete that the classifier and all reviewers miss would apply without him. Do not re-litigate; a newly found hiding place is fixed in the classifier.
## 2026-11-11 — KI-142: a closed-short PO's line costs can be raised, never lowered (PR #1798)

**Decision (Mason, in session, 2026-11-11: "A: No cost cuts"):** once a purchase order is closed short, no line cost on it can go down; a raise still lands. A price mistake on a closed PO is fixed on the vendor bill or with a vendor credit.
**Why:** a closed PO's bills must never total more than what arrived. Allowing cost cuts kept reopening that rule (Sol rounds 1-3 on the same mechanism); refusing them removes the whole class.
**What this forbids/implies:** `_guard_closed_po_item` refuses any unit-cost cut on a closed PO line (`PO_CLOSED_COST_CUT`), received or not, with no override. Migration `20270103180000_po_close_short`.

## 2026-11-11 — #1775: Mason owner-accepted 1 Sol finding(s) at `6b65dddba716`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1775 at `6b65dddba716` (base `465e84ae66fe`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `supabase/migrations/20270103170000_cycle_count_variance_vs_onhand_at_count.sql:133`, text sha256 `a3b3a249619ae80a` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our buisness (ref 978bfeba148a)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-11 — #1775: Mason owner-accepted 1 Sol finding(s) at `f33870f53508`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1775 at `f33870f53508` (base `947da5a9b59f`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `supabase/migrations/20270103170000_cycle_count_variance_vs_onhand_at_count.sql:133`, text sha256 `393fc93953fe9ff4` (the wording stays with the proof, not here)
  Mason's reason: this case cannot happen in our buisness (ref 5e28b172441b)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-11 — #1775: Mason owner-accepted 1 Sol finding(s) at `859b6c2793db`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1775 at `859b6c2793db` (base `d77d9d5d2deb`) found 1 BLOCKER/HIGH finding(s). Mason judged it a business non-issue, for the reason below.
- Finding 1 (HIGH) at `supabase/migrations/20270103170000_cycle_count_variance_vs_onhand_at_count.sql:133`, text sha256 `4eb8544250ce887b` (the wording stays with the proof, not here)
  Mason's reason: we post each product's receipts and deliveries before counting it (ref cae57212a6bb)

**What this implies:** the D12 pre-season count follows the procedure in the reason above; a change to that procedure needs a new decision from Mason.
## 2026-11-10 — Brand PR B: a delivered brand's restricted-use record carries the brand's own EPA number, one record per brand (PR #1765)

**Decision (Mason, in session, 2026-11-10: "One record per brand"; "The brands own number"):** when the driver recorded the brand that went off the truck, its restricted-use record carries **that brand's EPA number**. A line delivered as two brands gets **one record per brand**, each naming the same invoice line and its brand. A line with no brand recorded, or a brand with no number, keeps the product's own number, as REG-1 does today.
**Why:** the point of Brand PR B is a record of the brand actually sold; under REG-1's "the product's own number" the brand would change only the paperwork.
**What this forbids/implies:** supersedes, for lines with a recorded brand, REG-1's "the product's own number" and #1746's "one active record per line" (it becomes one per line per brand). Invoice lines are not split by brand. Everything else in REG-1 stands per brand: capture at save, any Yes records it, a Yes always wins, a Yes at posting wins, a missing number never blocks. Plan: `docs/plans/2026-11-08-product-BRAND-PRB-BUILD-SHEET.md` section 14.
## 2026-11-11 — #1770: Mason owner-accepted 2 Sol finding(s) at `bf00558ca02b`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1770 at `bf00558ca02b` (base `d77d9d5d2deb`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (BLOCKER) at `docs/manual/DECISION_LOG.md:15`, text sha256 `38bc41d4e0c448db` (the wording stays with the proof, not here)
  Mason's reason: that entry is my own acceptance (ref b254617911bf)
- Finding 2 (HIGH) at `supabase/migrations/20270102100000_ki108_stock_matches_history.sql:99`, text sha256 `35671a6b9e8b1435` (the wording stays with the proof, not here)
  Mason's reason: stock counts are not in use; KI-134 will fix count timing (ref 114fff30fac0)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-11 — #1770: Mason owner-accepted 1 Sol finding(s) at `f5fa14d661f0`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-11).** Sol's review of PR #1770 at `f5fa14d661f0` (base `69774ac6e326`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `supabase/migrations/20270102100000_ki108_stock_matches_history.sql:99`, text sha256 `94347679d229a520` (the wording stays with the proof, not here)
  Mason's reason: stock counts are not in use; KI-134 will fix count timing (ref d0900abc16e7)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-10 — #1751: Mason owner-accepted 1 Sol finding(s) at `d922c2698393`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-10).** Sol's review of PR #1751 at `d922c2698393` (base `69774ac6e326`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (BLOCKER) at `docs/manual/DECISION_LOG.md:15`, text sha256 `fee19c69091049d0` (the wording stays with the proof, not here)
  Mason's reason: that entry is my own acceptance (ref c3b60308c985)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-10 — #1751: Mason owner-accepted 2 Sol finding(s) at `d2d1bc8c4461`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-10).** Sol's review of PR #1751 at `d2d1bc8c4461` (base `f52a57230c83`) found 2 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (BLOCKER) at `docs/manual/DECISION_LOG.md:15`, text sha256 `c3593fa2f9462217` (the wording stays with the proof, not here)
  Mason's reason: that entry is my own acceptance (ref 7e8f8a878f38)
- Finding 2 (HIGH) at `src/lib/sentryError.ts:30`, text sha256 `61bb6daccd365570` (the wording stays with the proof, not here)
  Mason's reason: our database never sees login tokens (ref 17313d83176e)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-10 — #1751: Mason owner-accepted 1 Sol finding(s) at `180cc033215d`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-10).** Sol's review of PR #1751 at `180cc033215d` (base `a1ba9e63db65`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `src/lib/sentryError.ts:7`, text sha256 `e229b53d6733379a` (the wording stays with the proof, not here)
  Mason's reason: our database never sees login tokens (ref c09bcfbaaa78)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-10 — Sentry gets a database error's wording, figures blanked (KI-115)

**Decision (Mason, 2026-11-10, relayed from his session: "Send wording (B)").** Sentry error titles carry the database message's own wording, so an error reads as its reason instead of "[object Object]". Login tokens are removed whole first, then every run of digits becomes "#" (`src/lib/sentryError.ts`). The other choice was to send only a reason label or error code. Mason accepts that the wording may name a product or other record (Sol, KI-115 billing batch, round 3). Reviewed: the database messages carry product names, ids and amounts, and none were found with customer names or emails. That acceptance is his own `owner-accept-sol-finding` record, not this entry.
**What this forbids/implies:** do not send free text other than this scrubbed message, for example `details` or `hint`. Do not blank figures before tokens are removed. A new database message that would quote a customer's name or contact details must not be raised.
## 2026-11-10 — #1756: Mason owner-accepted 1 Sol finding(s) at `0fc8d1c59d0e`

**Decision (Mason, owner-accepted by `accept <code>` reply, 2026-11-10).** Sol's review of PR #1756 at `0fc8d1c59d0e` (base `3e72201b4784`) found 1 BLOCKER/HIGH finding(s). Mason accepted each one as a business non-issue, so the PR may land without fixing them.
- Finding 1 (HIGH) at `src/lib/sentryError.ts:9`, text sha256 `e075ef7905bf21cd` (the wording stays with the proof, not here)
  Mason's reason: our database never sees login tokens (ref cddc292eff89)

**What this implies:** the owner-accepted Sol proof covers that review plus the one commit that adds this entry, and carries like any Sol proof (a clean main merge, a restamp, the post-apply records). Any later change on the Sol list needs a normal Sol review.

## 2026-11-10 — Sentry gets only known-safe fields, built fresh (KI-115, option B)

**Decision (Mason, 2026-11-10, relayed from his session: "Safe fields only (B)").** Every Sentry event, error or performance sample, is rebuilt in `src/lib/sentry.ts` from an allow-list: error type and title, stack frames (file, function, line, column), our own tags, the user id, breadcrumb category, level and time, path-only urls and span names, trace ids, and the SDK's own bookkeeping. Dropped: `extra`, every other context, request query, headers and cookies, the serialized copy of a plain error object, breadcrumb messages and data, and span data. The alternative was to keep token-pattern matching across the whole event, which Luna kept finding new shapes for. The title is the only free text. It goes through `toSentryError`: tokens removed whole, then figures blanked (see the same-day entry "Sentry gets a database error's wording, figures blanked").
**What this forbids/implies:** do not send a new event field without adding it to the allow-list on purpose. Do not add pattern matching back as the main defence. The `extra` data on about 220 capture calls no longer reaches Sentry; put anything Sentry must see in a tag instead.

## 2026-11-10 — A restricted-use "Yes" at posting also creates the record (REG-1 Step 2, PR `claude/reg1-step2-redesign-e66693`)
## 2026-11-10 — #1706 (RT-2 step 1 unit spellings) redone for product families as 20270101010000; new Sol rounds

**Decision (Mason, in chat, 2026-11-10: "ok reg 1 is working so continue woek", lifting the same day's "Park it, REG-1 first").** The parked `20261229170000` refused live (`RT2A_UNLISTED_SPELLING`, nothing changed) because 18 of its 20 products joined one-size product families that night. It is renamed to `20270101010000` (never applied, never on main) and redone: a family stores a rate unit but no stock unit, so the 19 stock-unit moves leave their families alone; the Imazuron Herbicide family moves `LB` to `Lb` with its one size. The family copy needs a family event with a named person, which a migration has not, so the migration moves the family row itself and disables `trigger_zz_guard_product_parent_values` for the single Imazuron UPDATE (the same pattern Sol accepted for the setup guard); no `product_parent_events` row is written. Every family is pinned by id, name, rate unit and its exact sizes. This is a new design, reviewed fresh from Sol round 12. The live apply needs Mason's fresh approval.

## 2026-11-09 — #1706 (RT-2 step 1 unit spellings): Sol round 10's two findings fixed; one more Sol round

**Decision (Mason, in chat, 2026-11-09: "fix and babysit this pr and merge it").** Sol round 10 on PR #1706 found a HIGH and a MED; both are fixed as planned, and Sol may run once more on the fixed head. HIGH: Autumn Super 51 WDG and Cimarron Plus no longer move from `oz` to `Dry oz` in step 1, because `refresh_watchdog_flags` compares a saved job's rate unit with the product's, so the move would silently drop an over-rate warning; they move in RT-2 step 2 with a watchdog fix. MED: the 19 stock-unit moves (`Oz` to `oz`, `Qt` to `qt`) now move those products' `inventory.unit_size` snapshots in the same transaction, so the product page's "Total on hand" still adds them up; the snapshot count is pinned (0 live) and any other count refuses. If this Sol round is not clean, the finding goes to Mason in plain English instead of another patch.

## 2026-11-09 — #1706 (RT-2 step 1 unit spellings) gets Sol round 5 after its restamp

**Decision (Mason, in chat, 2026-11-09: "Yes, run Sol").** PR #1706 may run Sol round 5. Sol round 4 was clean at `857dba741`; RT-1 (20261229110000) then went live first, so both migrations were restamped to 20261229130000 and 20261229140000 at `f55497896` with byte-identical SQL. The restamp carry handles one migration per commit, so this round re-confirms the restamped head. No finding keeps returning.
## 2026-11-10 — Vendor bills on a PO are limited by what arrived, except before anything arrives (KI-143, PR #1769)

**Decision (Mason, 2026-11-10, answering two questions relayed by the sweep session):** (1) "No, let early bills through": a bill entered before any goods arrive on its PO needs no reason up to the ordered total (+5%), accepting that a PO later short-shipped could then be billed in full with no warning. (2) first "Yes, allow it", then corrected the same day: "no do not allow to go more than was ordered without a reason". Billing above the ordered total (+5%) needs a reason even when more arrived.
**Why:** bills were checked only against the ordered total, so a short shipment could be billed and paid in full with no question; early bills are normal for prepaid orders.
**What this forbids/implies:** once anything has arrived, the limit is the smaller of the received value and the ordered total (+5%); before that, the ordered total (+5%). Above the limit the bill needs the existing confirmation and a reason, logged with the amounts. The check runs when a bill is entered or edited; it does not re-judge saved bills later.

## 2026-11-10 — The P&L subtracts commissions only on sales billed in CRX (To-Do decision 15, KI-125)

**Decision (Mason, in session, 2026-11-10: "Only CRX-billed"):** Bottom Line P&L and Monthly Summary subtract a sales commission only when its order has a CRX invoice counted in that period's revenue (posted, overdue or paid, by invoice date). Chem Man-billed sales are not brought into CRX revenue.
**Why:** the reports subtracted commissions on every booked order but counted only CRX-invoiced revenue, so most 2026 sales (billed in Chem Man) showed commission cost with no matching revenue and a six-figure loss that is not real ([2026-11-10 sweeps](sweeps/bug-sweeps-2026-11-10.md), sweep 3 #1).
**What this forbids/implies:** commissions and revenue in these two reports must be matched through the same invoices; commissions on Chem Man-billed orders stay out of the CRX P&L. From 2027-01-01 all billing is in CRX, so the rule then covers every sale. The fix is a reviewed migration (money report, Sol-listed); KI-125 stays open until it is live.

## 2026-11-10 — A restricted-use "Yes" at posting also creates the record (REG-1 Step 2, PR #1746)

**Decision (Mason, in session, 2026-11-10: "Yes, Yes at post wins", after Sol round 1 on the redesign):** when an invoice is posted, a line whose saved answer is No or Not reviewed, but whose size, saved number or captured number says restricted use at that moment, is upgraded to Yes and gets a record. Upgrades only, never downgrades; the record keeps the number and signal word saved with the line.
**Why:** Sol found that a size ticked restricted-use after a line was saved, followed by a quantity or price re-save, posted with no record (the capture is kept on such saves). Posting is the moment the sale becomes final, so it takes any Yes known then.
**What this forbids/implies:** only the posting transaction upgrades (`posted_at = now()`); a later standalone run on an already-posted invoice changes nothing, and such a line stays on Sales to check (KI-118). Supersedes, for posting only, "later label changes never change what a saved or posted sale records" in the 2026-11-10 capture-at-save entry: a later Yes still never removes or changes a record, but a Yes known at posting adds one.

## 2026-11-10 — Restricted-use records name their invoice line (REG-1 Step 2 redesign, PR #1746, replaces PR #1688)

**Decision (Mason, in session, 2026-11-10):** PR #1688 was parked after 13 Sol rounds and is replaced. A restricted-use record now points at the invoice line it records (`rup_sales_records.invoice_item_id`); a sale "has its record" when an active record names its line. Nothing is matched by number, unit, price, signal word, customer or order any more.
**Why:** every Sol round on #1688 found another way that inferred match went wrong (the root cause in `docs/plans/2026-11-10-reg1-step2-record-line-link-CONTRACT.md`).
**Decisions made with it (Mason, 2026-11-10):**
- *"we will not make sales before it is turned on so it doesnt matter this is not a live active SAAS"*: sales and data from before the switch-on are out of scope. No backfill, no special listing of sales posted before the seed, and the migration refuses if an active record exists (live had 0 records and 6 posted product lines on 3 invoices). **Accepted trade-off:** a sale posted before the seed that was restricted use is listed on Sales to check only if the seed day's facts say Yes.
- A return credit (credit memo) never creates or needs a restricted-use record and never appears on Sales to check ("Nothing").
- Voiding an invoice voids its restricted-use records ("Cancel them too"); the database does this for any way an invoice leaves posted, paid or overdue.
- Field-application invoices get restricted-use records, under the invoice's own customer ("Yes, record them"). They had none before, because the posting rule needed an order.
**What this forbids/implies:** one record per sale line (two lines of one product are two records); only the posting function writes records (app users lose direct write access; no screen used it); a line with an active record cannot be deleted. Decisions below that stand: capture at save, a Yes always wins, any Yes records it, the product's own number, "Unit not set", the seed refuses while records exist, reason required. Decisions below made moot by the link: every rule about which record "covers" a line, duplicate and conflict handling, the record's customer-and-order match, and `posted_before_seed`. **Deferred, named:** a posted line that turns restricted use later is listed for a person, but recording it from the list is a later step.

## 2026-11-10 — EPA registrations: restricted-use answer captured when a sale is saved (REG-1 Step 2, PR #1688)

**Decision (Mason, in session, 2026-11-10: "Capture it at save", after Sol round 8 on PR #1688 parked it):** once registrations are switched on, the database stores each invoice line's restricted-use answer (any Yes, as decided 2026-11-09), its product's EPA number and signal word when the line is saved, in a private table only the database writes; the seed stores them for every line that exists; posting records exactly what was stored. This replaces the "facts at posting" rule below.
**Why:** Sol rounds 1 to 8 all traced to one cause: posting judged a sale by facts that could change after it was saved (a label corrected, a number moved). Storing the answer at save removes that cause instead of patching each case. Astra challenged the design first (25 findings, folded in).
**What this forbids/implies:** later label changes never change what a saved or posted sale records; Sales to check lists a sale captured No or Not reviewed whose number is later reviewed Yes, for a person. **Accepted:** a save that rebuilds an invoice's lines (the invoice editor, field-application saves) captures them again as of that save.
**Follow-up decision (Mason, in session, 2026-11-10: "Yes, drop it", after Luna round 8):** a sale posted before the switch-on is judged like any other sale. A restricted-use record written before it counts only when it matches the captured number, signal word, unit, price and amounts; otherwise the sale stays on Sales to check for a person. **Why:** the old posting rule records only a product's first line, so trusting old records could hide unrecorded quantity; live had 0 restricted-use records and 1 line on a ticked product.
**Follow-up decision (Mason, relayed by the captain session, 2026-11-10: "Yes to both", after Sol round 9 on PR #1688):** "a Yes always wins". A line's answer is captured again whenever its saved number changes, a blank number filled in by the app included, and a re-capture on the same product never turns a Yes back to No. Every line already posted when the seed runs, on a product with an EPA number, is listed on Sales to check (`posted_before_seed`) for a person, because the seed can only read that day's facts. **Why:** Sol round 9 found a blank-number line that later got its product's new restricted-use number kept its old No, and a product unticked since a past sale would be seeded No and never listed; live 2026-11-10 had 1 such posted line.
**Follow-up decision (Mason, relayed by the captain session, 2026-11-10: "Yes, fix both", after Sol round 10):** Sales to check also lists a posted sale captured No or Not reviewed when its product's own restricted-use tick says Yes now (any Yes now, as for a registration), and Edit registration refuses a change with no reason (`EPA_REGISTRATION_REASON_REQUIRED`).

**Follow-up decision (Mason, in the PR #1688 landing session, 2026-11-10: "Yes, fix both", after Sol round 11):** the seed (and its preview) refuses while any active restricted-use record exists (`EPA_REGISTRATION_SEED_RECORDS_EXIST`; live had 0), so no record made under the old rules sits beside the captured ones; and a registration turning restricted use lists a sale even when a record for its key exists but does not cover it.

**Follow-up decision (Mason, in the PR #1688 landing session, 2026-11-10: "Yes, fix all five", after Sol round 12):** every line already posted when the seed runs is listed once on Sales to check (`posted_before_seed`), with or without a number (live: 6 lines on 3 invoices, none with a number on the line). The seed locks the restricted-use records while it runs; a record counts for a sale only under that invoice's customer and order (posting refuses one under another); the registration-edit list follows the Sales to check rule; registration dates refuse `infinity`.

## 2026-11-09 — EPA registrations: no sale capture and no product-master guards (REG-1 Step 2, PR #1688)

**Decision (Mason, in session, 2026-11-09: "epa numbers are not a big deal and do not wan tover complicated system to manage", then "Yes, simplify", then "Drop them"):** REG-1 Step 2 keeps only the registration list, its plain edit tool, the one-time seed, and restricted-use posting by the number each line was sold under. No per-line capture of label facts, no guards on sizes or brands, no copying of facts from a registration to sizes or brands, no registration-driven assign, label drafts or product setup. Posting records a sale when the sold number's registration or the product's own restricted-use tick says Yes.
**Why:** the capture and the guards drove twelve Luna rounds of new HIGHs on the same mechanism (passes, triggers, wrappers). The SQL fell from about 2,800 lines to about 1,000 with nothing on the posting path depending on what was removed.
**What this forbids/implies:** sizes and brands keep their own label facts and can differ from their registration; don't add guards, passes or fact-copying to bring them back into line without re-deciding this. Accepted: a label corrected between saving and posting posts by the registration as it is at posting; a registration turned from No to Yes lists its old unrecorded posted sales on Sales to check; a re-saved split-billed field-application invoice takes its product's current number (KI-117).
**Follow-on (Mason, in session, 2026-11-09: "Yes, always record", after Sol round 2):** every restricted-use sale gets its record. Posting records a line when its number's registration, its product's tick, or its product's own number's registration says Yes, so a number typed on a line cannot avoid a record; a line with no number records with the number blank (as live did before) and stays on Sales to check, even if its product is later unticked. Both restricted-use products on live had no EPA number, so without this none of their sales would have had a record.

**Follow-on (Mason, in session, 2026-11-09: "Yes, product's number", after Sol round 3):** restricted-use records use the product's own EPA number at posting, as live does today, never the number stored on the invoice line. **Why:** the database keeps whatever number arrives with a line, so a wrong number on a line could file the record under it and hide it from Sales to check, and an old record under the product's number could be doubled. **Trade-off accepted:** a product whose number changes between a sale and its posting records under the new number. This supersedes "record under the number each line was sold under" above.

**Follow-on (Mason, in session, 2026-11-09: "Yes, accept it", after Sol round 4 on PR #1688):** Sales to check and a registration's list of posted sales to record judge each sale by its product's number and tick as they are now, the same rule posting uses. **Trade-off accepted:** if a product's number changes after a sale was posted without a record, that sale can drop off the list (live had 6 posted lines in total). Also from round 4: a sale line with no unit now records as "Unit not set" instead of failing posting, and the list's missing paging is deferred (admin-only and read-only; small history).

**Decision (Mason, in session, 2026-11-09: "Yes" to "any Yes records it", after Sol round 5 on PR #1688):** Sol would not pass the accepted gap above (a product moved from a restricted-use number to a non-restricted one before posting got no record and left the list), and Sol has no owner override, so the gap is closed instead. A sale needs a restricted-use record when ANY Yes says so: the product's tick, its number's registration, or the registration of the number saved on the line. The record still goes under the product's number at posting. **Why:** a wrong number saved on a line can only add a record, never lose one, and re-posting clears anything Sales to check lists, because posting and the list use the same rule. This replaces the round 4 trade-off above.

**Follow-on (Sol round 6 on PR #1688, implementing the decision above):** a record counts only the lines that are restricted-use under that rule (a same-price line saved under a No number is not added in), and a sale saved under a Not reviewed number stays on Sales to check even when its product's number now says No.

**Follow-on (Mason, in session, 2026-11-09: "One more round", after Sol round 7 on PR #1688):** the seed refuses while any active restricted-use record does not hold all the lines sharing its product, unit and price (today's posting records only the first line; live had no records at review), and a sale saved under a Not reviewed number stays listed even when its product has no number. The three files were restamped to 20261231200000, 190000 and 200000 to sort after RT-2a. If Sol round 8 is not clean, the PR is parked.
## 2026-11-10 — #1733 (KI-16 rate units): a voided invoice may bring back an unbillable blank-unit line; Sol round 6

**Decision (Mason, in chat, 2026-11-10: "Accept it").** Sol round 5 on PR #1733 rated HIGH the gap rounds 3 and 4 rated MED: the product rate-unit guard skips billed tickets, so a blank-unit blend line on a billed ticket whose product unit then changes to a per-X unit ("oz/cwt") is refused at re-billing after its invoice is voided. Mason accepts it: it is rare (four steps in that order), never bills a wrong amount, and the office fixes it by typing the line's unit. Blocking it instead would let old billed tickets block a legitimate product unit change. Recorded in KI-16. Sol round 6 may run on the head that records this, with no code change.
**What this forbids/implies:** do not extend the product guard to billed tickets, or re-check units on invoice void, without a new decision. If round 6 finds anything new, stop and bring it to Mason.

## 2026-11-10 — #1733 (KI-16 rate units) gets one more Sol round (round 5) after a merge of main

**Decision (Mason, in chat, 2026-11-10: "Yes, run round 5").** PR #1733 may run Sol round 5. Sol round 4 was clean at `1334014e7`; the only later change is a merge of `main` whose one conflict was the "Last verified" stamp line in `docs/manual/KNOWN_ISSUES.md`, and carry-forward refuses a merge that conflicted. No finding keeps returning: each Sol round found a different issue, all fixed or recorded as follow-ups.
**What this implies:** if this round is not clean, stop and bring the finding to Mason rather than patching on.

## 2026-11-09 — Turned-off use timings: the screens hide them; the database no longer refuses them (USE-1, #1710)

**Decision (Mason, 2026-11-09, #1710):** a turned-off crop + timing option is hidden by the pickers, but the database no longer refuses a save that holds it.
**Why:** Sol's third round on #1710 found the same "save races a turn-off" gap again, plus grouping sizes that hold a turned-off option failing. Mason chose the business trade-off that removes the mechanism: a rare product may keep a just-turned-off timing; it stays visible and an admin can remove it.
**What this forbids/implies:** do not re-add a database lock or refusal for turned-off timings without a new decision; the screens (USE-1 screens PR) must not offer a turned-off option. One pair twice on one row is still refused.

## 2026-11-09 — #1705 (RT-1 draft rates): counted units are checked against the label maximum; Sol round 6

**Decision (Mason, in chat, 2026-11-09: "yes do it").** Sol round 5 on PR #1705 found that a label maximum written in a counted unit (`each`, `ea`, `unit`, for example "1 each/acre") was reported "not comparable", so a house rate above it needed no reason. The build sheet (section 3.5 step 4) had listed only ounce, pint, quart, gallon, pound, gram and milligram as comparable. Counted units now compare too, with an each-kind row only, and the suggested-rate reader also reads `each`. Sol round 6 may run on the fixed head.
**What this implies:** this widens the build sheet's comparable-unit list. Mason's rule for this PR: a round-6 finding goes to him before any further fix. (Round 6 was clean at `a3b9b5a8d`.)

## 2026-11-09 — #1705 (RT-1 draft rates) gets one more Sol round (round 5) after the fluid-ounce fix

**Decision (Mason, in chat, 2026-11-09: "Yes, run Sol").** PR #1705 may run Sol round 5. Sol round 4 was clean at `6687055b5`; the Codex GitHub App then found that a label maximum written as "fluid ounce" lost its volume kind, fixed at `163e7e33e`. A label maximum whose unit spelling is not one the database recognizes is reported as "not comparable" rather than guessed. No finding keeps returning: each Sol round found a different issue, all fixed.
**What this implies:** if this round is not clean, stop and bring the finding to Mason rather than patching on.

## 2026-11-09 — #1649 gets one more Sol round (round 5) to confirm its fixes

**Decision (Mason, in chat, 2026-11-09: "Yes, run Sol").** PR #1649 (KI-25 part B, delivery receipts go through the server sender) may run Sol round 5. No finding keeps returning: Sol's last findings were fixed at `e23e75591`, and the only later change is a changelog wording fix; the merge gate found no saved Sol proof, so this round re-confirms the fixed head.
**What this implies:** if this round is not clean, stop and bring the finding to Mason rather than patching on.

## 2026-11-09 — Taha's merge hold covers a fixed list, not every PR

**Decision (Mason and Taha, Slack #crx-work, 2026-11-09):** our PRs stay open 4 hours before the merge only when they change a file on the Sol list, `src/` code with `customer` or `product` in its path, shared plumbing (`.github/`, `src/lib/`, `src/types/`, `package.json`, `package-lock.json`), or a file in one of Taha's open PRs. Every other PR (docs, tooling, EPA, compliance or field-setup work that touches none of these) merges once checks pass and the review is clean. Every live migration apply, in any area, keeps the enforced hold (#1667) unchanged. Supersedes the 2026-11-08 "every PR waits 4 hours" rule and item (4) of the 2026-11-06 entry below.
**Why:** Mason's EPA, docs and field work was waiting 4 hours with nothing of Taha's at stake. Taha asked to keep the database, orders, deliveries, customers, products and shared plumbing on the list, because billing reads them or depends on them.
**What this forbids/implies:** when unsure whether a PR is on the list, hold it. Rule: `.claude/commands/ship.md` Step 8 item 4a. The merge hold is still a written rule only; the apply hold is enforced by `tahaHoldProblem` in `.claude/hooks/migration-landing-gate-lib.mjs`.
## 2026-11-09 — Email Confirmation stays a hand send from the screen; two rare duplicates are accepted (KI-25 follow-up)

**Decision (Mason, in session, 2026-11-09: "Yes, allow it"; widened the same morning: "Yes, accept it"):** Email Confirmation keeps sending from the office's screen after `close_delivery_receipt` pauses the server's queued receipt (PR #1678). Three rare cases are accepted: two office users pressing it for the same delivery within seconds can both email the customer; a void in the seconds between the go-ahead and the hand send does not stop that send; and a second office user may mark the paused receipt handled while a hand send is still going, so if that send then fails the receipt is off the list (the sender sees the failure and can press Email Confirmation again).
**Why:** Sol (round 4) and Luna both asked for the go-ahead to be an exclusive permission that also holds the delivery until the email leaves. That needs a "sending now" lock plus rules for a failed send, or moving the hand send into the server sender: a redesign. The duplicate this work exists to stop, the server emailing a copy after the office sent one, is closed; a delivery that is already not completed is refused (`DELIVERY_NOT_COMPLETED`, checked before any replay).
**What this forbids/implies:** don't add a sending-now lock or make `paused` an exclusive send permission in `close_delivery_receipt` (`20261221100000`) or make `handled` wait for an in-flight hand send, without re-deciding this; a matching retry of a used key re-checks the same receipt as it is now, never an earlier saved answer, and never acts on a receipt re-queued since (`DELIVERY_RECEIPT_CHANGED`). Closing these fully means sending Email Confirmation through the server sender.
## 2026-11-09 — KI-30 EPA corrections: the restore check reads history, not today's number; no follow-up check

**Decision (Mason, in chat, 2026-11-09: "drop the check").** The check-only follow-up migration `20261215120000_ki30_epa_followup_checks` (never applied) is dropped from PR #1653. The restore data proof in `supabase/baselines/README.md` keeps requiring a change-history row that set each of the 48 corrected numbers; it does not compare each product's current number.
**Why.** Sol asked eight rounds running for a stricter check; the stricter one (current number must equal the 2026-11-08 list) would fail a restore whenever the office later edits a number for a real reason, such as a new EPA registration. The correction itself is live (`20261214100000`, ledger `20261108192049`).
**What this implies:** don't add a current-number check for these 48 products without re-deciding this. If a restore brings back pre-correction numbers, the proof fails and the correction is re-run by hand.
## 2026-11-09 — Sol round 5 is a hard stop until Mason's trade-off is recorded

**Decision (Mason, 2026-11-09 overnight-run retro: "spin both up in fresh sessions"):** from Sol round 5, `scripts/write-codex-push-proof.mjs` refuses a full Sol run until this log has an entry dated that day or later naming the PR as `#<n>`. Rounds 3–4 keep the warning line.
**Why:** PR 1653 reached Sol round 8 past the round-3 warning before Mason was asked; he then decided in one message.
**What this forbids/implies:** at round 5, ask Mason the business trade-off (AGENTS.md Operating Contract), record his answer here naming the PR, commit, then re-run. `--dry-run` and the carries are unaffected. Supersedes the warning-only part of the 2026-11-06 round-count entry.

## 2026-11-09 — Build the name-vs-brand report (CLN-3) before brand entry starts

**Decision (Mason, in session, 2026-11-09: "I agree build report before typing in brands"):** CLN-3, the read-only report of products whose bracketed name brands disagree with their saved brands, is built before Mason starts entering brands, not after brand PR B as the Product Master grand plan ordered.
**Why:** it then serves as the brand-entry worklist and afterwards as the ongoing check. It has no technical dependency on PR B, which leaves brand storage and `get_product_brands` unchanged. Plan: `docs/plans/2026-11-08-product-CLN3-BUILD-SHEET.md`.
**What this forbids/implies:** don't hold CLN-3 behind PR B. If brand storage or the brand list rule changes, re-check the report's copy of that rule.

## 2026-11-08 — Field split rules: who may be billed, split dates, the extra penny, archiving fields

**Decision (Mason, in chat, 2026-11-08: "I agree with all rest", accepting the recommended answers to foundation 18.1 questions 1, 3, 4 and 5 in `docs/plans/2026-11-08-fields-who-pays-BUILD-SHEET.md` §5):**
- **Who may be billed (KI-76):** a field split bills only payers saved on the field's split, or on the job's own split. To bill someone else, the office adds them to the field's split first (any active customer). A line changed before posting may re-weight those payers but not add a new one.
- **Split changes:** a new split starts on a date the office picks (any date, past or future, from the first package on; superseded the earlier today-only limit, see the 2026-11-08 Astra-review entry below); work dated on or after it uses it; posted invoices never change; an unposted draft keeps its split until someone presses "refresh split", which is logged.
- **Extra penny:** leftover cents go to the primary payer (usually the grower), the same rule as the chemical-sale Bill Split.
- **Archiving:** fields are archived, never deleted. Admins and sales reps archive; archiving is blocked while the field has open or unbilled work; only admins restore.
**Why:** one rule set for every billing path, matching Taha's chemical-sale split where they meet, and no billing history lost.
**What this forbids/implies:** no field-billing path may bill a customer outside the field's (or job's) split; no hard delete of fields from any screen.

## 2026-11-08 — Field splits: separate application and product shares; "shared with" on bills; posted field invoices editable until money or month close

**Decision (Mason, in chat, 2026-11-08 evening, after the plan was compared with other ag retail software):** each payer on a field's split has an application share and a product share, set on the field; application and fuel-surcharge lines start from the application shares, product lines from the product shares, and any one line can still be changed by hand before posting. Each payer's invoice shows who else shares it. A posted field-application invoice can be edited (unpost, change, re-post, whole payer set) while no payment, prepay, credit or write-off is applied to any invoice in the set and its accounting month is open; after that, only a credit and a new bill.
**Why:** matches how other ag retail systems split landlord and tenant bills by product group, with only the two groups CRX needs, and lets the office fix a bill before money or the month makes it final.
**What this forbids/implies:** replaces the yes/no "pays application" flag in the fields-and-who-pays plan (`docs/plans/2026-11-08-fields-who-pays-BUILD-SHEET.md` §0); no edit of a posted field invoice once money touches it or its month closes.

## 2026-11-08 — Field splits: any start date from the start; fuel surcharge follows who pays application

**Decision (Mason, in chat, 2026-11-08, answering build sheet questions 6 and 7 after the Astra review: "fuel surcharge follows who pays application" and "no i want split fields now"):** a payer excused from the application charge also starts at 0% on fuel surcharge lines; and the office may give a field split any start date, past or future, from the first package (FP-1), instead of only today's date until February.

**What this forbids/implies:** the old invoice, job-transfer, blend-ticket and field-linked order screens are not made date-aware. Mason confirmed the same day that field application invoices are not billed until February, the feature is used from about March, and the old screens stay on for testing only ("im not using them so just keep them on so we can test etc no real orders will be entered"); each later package's cutover checks that no real record went through an old screen. A nightly job keeps the old copy current when a future split starts. Flat fees were not covered by the answer; they default to the full field split until Mason says otherwise. Every line can still be changed before posting.

## 2026-11-08 — Field splits fill every invoice line, and each line can be changed before posting

**Decision (Mason, in chat, 2026-11-08, answering foundation 18.1 question 2: "yes we need to also be able to split line items by different shares than saved to the field. field level splits always auto populate based on field but we need to be able to adjust the split before posting invoice and change line items at different percentages and shares"):** a field's split group can mark a payer as not paying the application charge, every field-billing invoice line starts from the field's split, and before posting the office can give any line its own payer percentages.
**Why:** real splits differ by charge (a landlord who pays product but not application) and sometimes by line; the field split is the default, not a lock.
**What this forbids/implies:** the field-application engine must bill line by line (the per-line engine, build sheet FP-5a in `docs/plans/2026-11-08-fields-who-pays-BUILD-SHEET.md`); each line still adds to exactly 100% in the database; a line change never edits the field's saved split; posting snapshots each line. Which payers a line may add is still question 1 (KI-76).

## 2026-11-08 — Re-activating an applicator never takes a field off another sprayer's board (KI-28 review)

**Decision (Mason, in session, 2026-11-08: "sometimes the same field is sprayed by both sprayers"; "any sprayer should be able to just pick up field and start spraying, not wait on someone from office"):** when a job already on sprayer A's board is reassigned to B while B is inactive, re-activating B does not move the field off A's board. B, as the job's applicator, already sees the job in the field app and can start and complete it; A keeps the field and can start it.
**Why:** Taha's review of PR #1652 suggested re-pointing such rows to B. Two sprayers sometimes work the same field, and the board holds one sprayer per field, so moving it would take work away from A. The real-schema proof shows B already gets the job without an office step.
**What this forbids/implies:** don't make `_sync_job_location_dispatch_on_applicator_qualify` overwrite or replace a dispatch row held by someone else without re-deciding this. A dispatch row whose sprayer differs from `jobs.applicator_id` is allowed, not a defect.
## 2026-10-13 (recorded 2026-11-08) — no database season check on posting, for now

**Decision (Mason, in chat, 2026-10-13: "skip it").** Posting does not get a database check that refuses an invoice from another season. The "this season only" rule for Post All and Select All stays in the screens (PR #895). Posting an older invoice on purpose from its own page stays allowed.
**Why.** The only gap is a race: an invoice whose season changes between the screen's check and the posting step. It needs two people editing the same invoice at the same moment and had not happened.
**What this implies:** the gap stays recorded in `docs/changelog.d/2026-10-12-invoice-lists-season.md`. A later small change may add the check. This entry was only on the unmerged `pra-work` branch until the [2026-11-08 branch salvage](../audits/2026-11-08-abandoned-branch-salvage.md).

## 2026-11-08 — A re-activated applicator's open jobs go straight onto the Dispatch Board (KI-28)

**Decision (Mason, in session, 2026-11-08: "A: show them right away" / "Yes do the recomended option"):** when a person is re-activated or made an applicator, their already-assigned open jobs go straight onto the Dispatch Board even if their license has expired, the same as adding a location to their job today. The license is checked when a job is assigned, and the Expiring Licenses card warns.
**Why:** holding such jobs back until a license was renewed needed license triggers and locks that Sol found a new same-instant race in three rounds running (PR for KI-28). Dropping the hold-back removes that whole mechanism.
**What this forbids/implies:** don't re-add a license check to `_sync_job_location_dispatch_on_applicator_qualify` (`20261215100000`) without re-deciding this; a license rule for dispatch belongs at assignment or on the board.

## 2026-11-07 — A product with no EPA number can be given one; old blank invoice lines may then show it

**Decision (Mason, in session, 2026-11-07: "Yes, allow it"):** a parent EPA correction is not blocked by an old invoice line with no EPA copy when that line's size had no number either. Such a line showed none; after the correction, a reader that falls back to the size (the customer year-end summary) shows the added number. Printed invoices and statements print only the line's own copy, so they do not change. A blank line for a size that HAS a number still blocks, because it would show a different number.
**Why:** Sol (round 3, PR #1611) found that a parent with no number could otherwise never be given one; Luna objected that the old line would change from blank to a number. Showing the product's real label beats a product that can never be fixed.
**Enforcement:** `_product_parent_identity_after` in `supabase/migrations/20261207113000_parent_epa_correction.sql`, proven by `scripts/smoke/prove-parent-epa-correction-real-schema.mjs`.

## 2026-11-07 — A reversal belongs to the Central day its row was made (KI-18)

**Decision (Mason, in chat, 2026-11-07):** reversing a write-off or a credit application checks only the accounting month of the Chicago (Central) day the write-off or application was made, the day its apply already checked. A row made at 9 pm Central on Oct 31 is October's: a closed October refuses its reversal, a closed November does not.
**Why:** KI-18 batch 1 checked both the UTC and the Chicago day, so a row made 6/7-11:59 pm Central on a month's last day could not be reversed once either month closed. Live had 0 write-offs and 0 credit applications when this was decided, so no existing row changes month.
**What this forbids/implies:** don't re-add the UTC-day check to `reverse_credit_memo_application`, `_unapply_return_credit_guard_impl_20260826`, `_void_invoice_split_provenance_impl_20260719` or `_reverse_write_off_replay_impl_20261015` (`20261206110000`).

## 2026-11-07 — Weight per gallon is capped at 20 lb/gal (DM-2 and DM-1 match)

**Decision (Mason, in session, 2026-11-07):** "there is no liquid that heavy, most is 8lb-12lb is normal range of product weights, set them both to 20lbs". DM-2's density limit drops from 25 to 20 lb/gal, matching DM-1's 20 lb/gal strength limit.
**Why:** the cap is a typo guard; real products run about 8 to 12 lb/gal, and the two sheets disagreed (flagged on PR #1617).
**Enforcement:** `supabase/migrations/20261207100000_product_weights.sql` (table CHECK and `set_parent_density` range check, changed before its live apply), proven by `scripts/smoke/prove-product-weights-real-schema.mjs`.

## 2026-11-07 — Sol: a test file is not money code by its name alone

**Decision (Mason, in session, 2026-11-07):** a changed test or spec (`__tests__/`, `*.test.*`, `*.spec.*`) no longer needs Sol just because its name carries a money word (`MONEY_PATH_WORDS`). Money code, migrations, Edge Functions and every listed path in `docs/reference/sol-required-paths.md` (tests under those paths included) still need Sol.
**Why:** on PR #1579 a one-line fix to `src/__tests__/return-credit-remediation-guards.test.ts` (matched by "credit") forced a full Sol of the whole PR after the live apply; that run reopened an unrelated, already-accepted area and cost two more rounds. A test cannot change what ships; the code it tests already needs Sol.
**Enforcement:** `.claude/hooks/sol-risk-lib.mjs` (`solRiskPathProblem`), proven by `.claude/hooks/sol-risk-lib.test.mjs` (fails before the change, passes after).

## 2026-11-05 — Anyone may quote at a tier other than the customer's; the check stays on the screen (KI-105, To-Do 1.6)

**Decision:** anyone, reps included, may override a customer's assigned price tier on a quote. Quote Builder warns and needs "Use Tier N" or the "Quote at Tier M anyway" tick before Save, for every role; the database never refuses a different tier (Mason, 2026-11-05). Supersedes the 2026-11-05 entry that parked the screen check until a rep-only database rule existed.
**Why:** the tier is a pricing judgment the person quoting may need to make; the screen check makes it deliberate.
**What this forbids/implies:** don't build a database refusal of a different tier for reps, and don't describe the screen check as a money invariant.
## 2026-11-07 — Statements use the AR Aging day ranges; aging takes "today" from the Chicago date

**Decision (Mason, 2026-11-07: "AR Aging ranges"; KI-18 batch 3):** customer statements bucket overdue amounts with the AR Aging page's ranges, 0-29 / 30-59 / 60-89 / 90-119 / 120+ days past due, replacing <=30 / 31-60 / 61-90 / 91-120 / >120. Every statement and aging path counts days from the Chicago date: screens pass `todayInBusinessTz()` (or `localToday()`, the same date), and `get_ar_aging`'s fallback date, the last one on the UTC `CURRENT_DATE`, moves to the Chicago date (`20261208100000`).
**Why:** a customer's statement and the AR Aging page disagreed about the same invoice at each range edge (30 days past due was "Current" on one and "30-59" on the other). The live database clock is UTC, so from 6 pm CST / 7 pm CDT `CURRENT_DATE` is tomorrow and an invoice moves into the next bucket a day early.
**What this forbids/implies:** every aging view (AR Aging page, customer page, Financial Dashboard strip, statements) uses one set of ranges; a new one uses them too. A new aging, statement or report function takes its "as of" date from the caller with no default, or defaults to `(now() AT TIME ZONE 'America/Chicago')::date`, never `CURRENT_DATE`.

## 2026-11-06 — Hands off Taha's PRs; he lands his own; we hold ours 4 hours

**Decision (Mason, Slack #crx-work, evening of 2026-11-06 Central, confirming a 2026-11-03 agreement):** (1) Mason's agents never push to a branch or PR Taha owns; they comment findings and Taha fixes them the same day, and an urgent fix is agreed with him first. Billing-rule changes go to Mason and Taha as a decision before any code. (2) Taha's six items, the billing plan included, are his through 2026-12-15 (exact list pending from Taha). (3) From billing-plan M4 on, Taha merges his own PRs; his clean Sol run on the final commit counts for the Sol rule, and he must use at least one non-Anthropic adversarial reviewer. Mason does not review his work or run agents monitoring his PRs. Billing-rule decisions stay with Mason. (4) Mason's agents hold their own Sol-list PRs, before any migration apply and the merge, until Taha submits a review or 4 hours pass after opening.
**Why:** on 2026-11-06 more than half of PR 1524's commits came from Mason's agents, including a billing-math change later reverted, so Taha's test results no longer matched what would ship and the same agents were writing and reviewing.
**What this forbids/implies:** narrows the autonomous-landing rule (2026-09-26) for Sol-list PRs. Rules live in `AGENTS.md` and `.claude/commands/ship.md` › Taha's PRs. No guard enforces the push ban or the hold yet: these are prose rules until a guard is built. Mason added the same day that Claude warns him, without blocking, when his own money or billing work may overlap Taha's items; his field application invoice work is his own (`CLAUDE.md`).

## 2026-11-06 — Sol skips the wait for an idle Codex App, and counts its rounds

**Decision (Mason, PR 1524 retro: "do item 1 and 2"):** the Sol pre-flight no longer waits up to 15 minutes for the Codex GitHub App when the App reviewed none of the PR's last 3 pushes, and every full Sol run prints "Sol round N on PR #n".
**Why:** on PR 1524 the App had stopped reviewing after `c5d7113e8`, yet each Sol round still waited 15 minutes for it; and about 6 rounds went into one rounding mechanism before Mason was asked the trade-off, because no one could see the count.
**What this forbids/implies:** the wait stays when the App reviewed any of the last 3 pushes or the PR has fewer than 3. From round 3 the wrapper points at the AGENTS.md stop rule (same mechanism a 3rd time: stop and ask Mason the trade-off). A pre-commit control-character check was proposed in the same retro and NOT approved.

## 2026-11-06 — Sprayed jobs lock each product's EPA number (lock per product)

**Decision (Mason, 2026-11-06: "Yes, lock per product"):** once a job is sprayed (spray record saved) or finished, every product already on that job keeps the EPA number the job recorded for it, however its line is edited, deleted or re-added; only a product never on the job takes the product's current number (and then keeps it). On a conflict the older number wins. The lock survives a spray record being deleted and re-entered. Migration 20261204120000, PR #1584.
**Why:** keeping numbers by job-line identity failed three Sol rounds on the same mechanism (save_job deletes and re-writes every line, so a line's identity does not survive a save). Locking by job and product has no such gap.
**What this forbids/implies:** kept numbers live in `job_product_epa` (insert-only); a job's unlocked products read `products.epa_registration`. Printouts move to the kept numbers in a follow-up PR. A correction made between the physical spray and its record being entered reaches the job.

## 2026-11-06 — A moved spray record makes its new job "Not recorded"

**Decision (Mason, 2026-11-06: "Mark Not recorded"):** when a spray record is moved to a job that was not yet sprayed or finished, that job's products are kept as "Not recorded", never at the product's current number. A job already sprayed keeps its own numbers. Migration 20261204120000, PR #1584.
**Why:** Sol found a new HIGH in three rounds in a row, each about a lock filled in when the true history is unknown; a moved record proves nothing about which numbers its new job used. The choice was block (refuse the move) vs loss (allow it, record no number); Mason chose loss, so nothing ever prints an invented number.
**What this forbids/implies:** a job or product ID that has kept numbers can never be reused (both refused with `JOB_EPA_HISTORY_ID` / `PRODUCT_EPA_HISTORY_ID`).

## 2026-11-06 — Signed-in users cannot write job chemical lines directly

**Decision:** Mason approved removing `authenticated` and `anon` INSERT, UPDATE, DELETE and TRUNCATE on `job_chemicals` (Mason, 2026-11-06: "Yes, remove it"; migration 20261204120000, PR #1584). Reads are unchanged.
**Why:** job lines are the input to a sprayed job's kept EPA numbers; the app never wrote the table directly (every write goes through save_job and the other definer-rights job functions), so direct writes were only a way around the server's checks.
**What this forbids/implies:** job lines are written only by server functions; a screen or script that needs a new kind of line write gets an RPC, not a direct grant. Re-granting direct writes is a permission change that needs Mason.
## 2026-11-06 — Duplicate ingredients are replaced, never linked (DM-1)

**Decision (Mason, 2026-11-06: "Yes, use replace"):** when two active-ingredient entries turn out to be the same chemical, an admin swaps the duplicate out on each product through the normal reviewed chemistry correction, then retires the unused entry. No merge, alias or "merged into" link exists.
**Why:** in the DM-1 plan, Sol found new HIGHs from the merge alias three rounds running (a decision race, an undo that broke its own rule, a CAS moved by the merge). Duplicates will be rare: a typed CAS number already reuses the existing entry (D-AA-1). Removing the link deletes the whole class of bugs, at the cost of a few more clicks per duplicate.
**What this forbids/implies:** this refines D-AA (2026-08-27). D-AA-1 now means "a CAS match reuses the entry", and a CAS that already belongs to another entry is refused rather than joined. D-AA-2's side-by-side approval is the possible-duplicates list, which Mason resolves by correction. Plan: `docs/plans/2026-11-06-product-DM1-BUILD-SHEET.md`.

## 2026-11-06 — A Deliveries export may miss a delivery cancelled or reactivated while it runs

**Decision:** Mason accepted that a multi-page Deliveries read (export, load sheet, calendar, driver view) includes every delivery that matches for the whole read exactly once, but a delivery cancelled, reactivated or moved in or out of the filters while it runs may or may not appear, and rows near an edit can sit a place out of order (Mason, 2026-11-06: "A: accept it").
**Why:** each page of 500 is its own database call, so no snapshot spans the read; three review rounds in a row found a new HIGH in the same multi-page mechanism (PR #1549). The alternatives were a re-check that asks the user to export again, or lifting the 500-row cap Sol required.
**What this forbids/implies:** `get_deliveries_page` with `p_after_id` and the screen's whole-list reads keep this behaviour; changing it (one snapshot across pages, a lock, or a re-check that refuses or retries the export) needs a new decision from Mason.
## 2026-11-06 — Cross-checking: whole-branch final Luna round, tests for screen bugs, no Terra; gate-file protection parked

**Decision (Mason, 2026-11-06: "i agree with the plan build it", then "Ship rules, park guards"):** (1) the Luna round that clears a change reads the whole branch at the head to be pushed, not just the newest fix commit; (2) a confirmed BLOCKER/HIGH in a screen that saves, uploads or imports is fixed only with a failing-then-passing test or observed behavior, and disputes are settled by a test or Sol, not Mason; (3) Terra is not added as a second reviewer; (4) Sol stays as it is; (5) putting the gate files themselves back under Sol is parked.
**Why:** on PR #1494 Luna came back clean on five fix commits while Sol found new HIGH/MED bugs each round (stale replies, in-flight clicks, a lost idempotency key), because Luna read only each fix. Mason first proposed Terra as a second reviewer for off-list changes; web research, a Sol plan review (27 findings) and an independent Opus review agreed that a mid-tier model from the same vendor adds little, and that scope and tests address the miss. The gate-file list was built, but four review rounds in a row (Luna twice, Sol twice) each found a new way around a file-by-file list; Mason first accepted it as best effort, then Sol refused to certify those accepted holes, so he parked it.
**What this forbids/implies:** never count a `--commit` round as the clearing round. `gpt-6.1-luna` does not exist for this account (re-probed 2026-11-06 beside a bogus control), so Luna stays `gpt-6-luna`; moving Sol to `gpt-6.1-sol` waits for a side-by-side on a known #1494 commit at a time when no Sol proof or parked migration is in flight. If the whole-branch round still misses what Sol finds, try Grok (`cursor` skill) on past cases before adding any reviewer. Open gap, unchanged since 2026-11-01: an edit weakening a gate, or the Sol list itself, lands on green checks. The parked fix is to make the merge gates judge a pull request with `main`'s copy of the Sol list, never the pull request's own, instead of growing a file list.

**Narrowed the same day:** MED/LOW-only fix commits skip the whole-branch rerun (Mason, 2026-11-06, retro: one 5-line hint took four extra Luna rounds on #1572). A commit fixing a BLOCKER/HIGH, adding anything beyond the findings, or touching a rule file (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/`, `docs/reference/`, `docs/workflows/`) still reruns: those files are the gates and Luna is their only model review (Mason chose this after Luna raised it three rounds running and Sol advised it).

## 2026-11-06 — A paged list clears its selection on every refresh and page turn

**Decision:** on the paged Orders list, any list read (a page turn, a new search, filter or sort, a refresh after an import or bulk action, a failed read) clears both the ticked rows and "Select All" (Mason, 2026-11-06: "Yes, clear it").
**Why:** "Select All" across pages holds a snapshot of every matching order. Sol found a new HIGH from that snapshot three rounds running on PR #1559: after a refresh, a bulk Delete or Export could include an order that had since left the filter. Clearing on every read deletes the snapshot's staleness instead of patching each refresh path; the cost is one extra click after a refresh.
**What this forbids/implies:** a bulk action on a paged list acts only on rows read for the list the user is looking at now. Other paged lists (Deliveries, and later Quotes and Invoices) follow the same rule.

## 2026-11-05 — A new HIGH from the same mechanism three rounds running also stops the work

**Decision:** the `AGENTS.md` stop rule gains a trigger: a NEW BLOCKER/HIGH that traces to the same mechanism (one lock, timer, guard, or piece of design) for the third review round in a row. The agent stops patching, names the mechanism, asks Mason the business trade-off that would let it delete that mechanism (for example duplicate vs loss, block vs warn), then re-plans through Astra plan review, Luna, then Sol (Mason, 2026-11-05: "Yes, start it").
**Why:** on PR #1495 (KI-25 delivery receipt queue) Sol rounds 7-12 each found a different HIGH, all from one send lock and its timeouts, so the "same HIGH survives two rounds" rule never fired and about 6 hours were lost. One business answer ("a duplicate receipt is better than a lost one") deleted the lock and the simpler design went clean in 3 rounds.
**What this forbids/implies:** never keep patching a mechanism that has produced a fresh BLOCKER/HIGH three rounds running; the round cap in `.claude/commands/ship.md` restates the trigger.

## 2026-11-05 — A quote's price tier check is parked until the rep-only database rule (To-Do 1.6)

**Decision:** Mason chose a screen-only tier check (2026-11-05: "A: screen only"); the parked screen check stays unmerged on `claude/quote-tier-credit-status` until the database rule is built (KNOWN_ISSUES KI-105).
**Why:** there are no regular sales reps yet, so only office staff and admins quote, and the screen-only check could not pass the independent review without the database rule behind it.
**What this forbids/implies:** "The database refuses a different tier from reps; admins may override" is a rep-only rule that becomes MUST before the first regular rep gets an account (To-Do 1.6 and section 17).

## 2026-11-04 — Blend tickets go through application records only (KI-93)

**Decision:** a blend ticket is recorded with an application record and billed with a direct invoice; creating an order from a ticket, linking a ticket to an order and Unlink are switched off (Mason, 2026-11-04).
**Why:** one ticket could take its products out of stock twice (application record and order delivery); five designs that kept both paths were broken by reopen, edit, move, Unlink and void paths. Live had 0 blend tickets.
**What this forbids/implies:** `20261107050000` makes the three order-path RPCs refuse `BLEND_TICKET_ORDERS_DISABLED` and a table guard refuses every link row. Never restore the old bodies or drop the guard without first building the "one-way paths" design (KI-93 design notes, option 2); someone typing an ordinary order for the same products is a business rule, not detectable.

## 2026-11-04 — Claude hooks run the same in Cursor; no Cursor-only hook file

**Source:** Mason, 2026-11-04, asking to set up Cursor to work on CRX alongside Claude and Codex, with the rule
that no guard is weakened to make Cursor work.

**Decision.** Cursor uses the existing `.claude/settings.json` hooks (it imports them) rather than a separate
`.cursor/hooks.json`, so one manifest keeps every guard for Claude Code and Cursor. Hook commands must run in both
Git Bash and PowerShell 7: paths start `$CLAUDE_PROJECT_DIR${CLAUDE_PROJECT_DIR:+/}`, and the merge guard's
fallback is `|| echo '<denial>'; exit 0`. Detail and the measured Cursor behavior:
`docs/reference/agent-guardrails.md` ("Cursor runs these hooks too").

**What this forbids/implies:** no other shell variable in a `.claude/settings.json` hook command
(`scripts/windows-hook-command.test.mjs` fails on one). A fallback that must deny exits 0, because Cursor ignores
the output of a hook that exits non-zero. Cursor's Supabase and Vercel plugins stay signed out until this lands.

## 2026-11-04 — Inventory costing parked as roadmap; short pre-season list instead

**Source:** Mason, 2026-11-04, after a harsh Sol (gpt-6-sol, high) review of the whole inventory proposal:
"i dont want this to be hard to manage or it wil be a overbuilt system that no one uses ... i am thinking of
holding alot of this work for later since i have more important features i need to focus on", then "Yes,
record it".

**Decision (D12).** Every inventory-costing phase (stock age and holding cost, cost of stock on hand, vendor-bill
matching and special-order margin, quote warnings) is parked as a roadmap idea with a stated trigger. Before
next season only a short list is in scope: fix KI-93 and KI-94, review the 14 March orders holding stock, run
the physical count as a controlled process, verify units for stocked products only, set reorder points for a
short list, return to POs and receiving in CRX, and relabel the pricing-basis value. Details:
`docs/plans/2026-07-16-inventory-costing-plan.md` section 0.

**What this forbids/implies:** no costing feature is built without a new go-ahead after its trigger is met.
The holding-cost numbers, supplier-price exposure, starting-date history, the Option B cost engine, freight,
rebates, lots and GMROI are cut. Each pre-season item is still built only on Mason's go-ahead, through its own
PR and reviews. The count comes before any estimated dates or costs are entered.

## 2026-11-05 — The post-apply carry also accepts the awaiting-type-regeneration line

**Source:** Mason, 2026-11-05, answering a retro proposal to "let the quick post-apply review accept
the routine test-list line": "Yes, do 1".

**Decision.** `--carry-post-apply` also accepts `src/lib/rpcContracts.test.ts` when the only change is
adding the PR's own migration timestamps to `MIGRATIONS_AWAITING_TYPE_REGENERATION`. The
regen-schema-registry skill requires that edit after every apply that adds functions, so before this
every such apply forced a second full Sol run (KI-27, PR #1493). Any other change to that file, a
timestamp of another migration, or a line outside that list still refuses and needs the full review.
Checked by `awaitingRegenProblem` in `scripts/write-codex-push-proof.mjs`, with no model call.

## 2026-11-04 — The post-apply records commit keeps the Sol review

**Source:** Mason, 2026-11-04, in session local_6f576522, answering a retro proposal titled "Stop the
post-apply paperwork from costing another full Sol review", which named it as loosening the merge gate:
"spin up separate session to do item 1".

**Decision.** After a live migration apply, the one commit that updates the records carries the
clean Sol proof instead of a second full Sol run: `write-codex-push-proof.mjs --carry-post-apply`.
It carries only when that commit sits directly on the reviewed head and touches nothing but
migration records, changelog notes, `KNOWN_ISSUES.md`, the regenerated schema registry, and
allowlist re-keys (same signature with a new hash, appended justification, real date). The
original review's 24 hours keep running. Notes alone carry with no model call. A change to the
schema registry or the allowlist, which feed guards and the live sweeps, carries only after a
focused Sol check of that one commit returns clean (a few minutes, not a full review).

**Why.** The written rule to put the post-apply docs in a separate PR did not hold: PR #1452
paid for a second full Sol run twice on 2026-11-04, and PR #1327 did before it. A mechanical
check replaces the soft rule.

**What this forbids/implies:** this loosens the merge gate for that one kind of commit. Any
other file, an added, removed or re-signatured allowlist entry, an executable or symlink, a
merge commit, or a stale or unclean review refuses, and the full review runs. Code fixes after
the apply still need Sol. Every other apply and merge check is unchanged. Accepted risk: nothing
checks live. A record can say APPLIED LIVE wrongly. Records only feed the parallel-work banner
and the doc-drift report; the apply gate reads the live ledger. The focused Sol check judges the
registry and the new hashes from the PR's migrations; the live sweeps and the registry-freshness
check still compare them with live.

## 2026-11-04 — A byte-identical migration restamp keeps its Sol and reviewer proofs

**Source:** Mason, 2026-11-04, in the retro of the WP-PM-11a-1 session (PR #1425, product rate lock), choosing that byte-identical restamps keep their Sol and reviewer proofs, then "spin up item 1".

**Decision.** When a reviewed migration must take a new timestamp because a newer one went live,
and the SQL is byte-identical (LF-normalized), the existing proofs carry to the new stamp instead
of a full re-review: the Sol proof (`write-codex-push-proof.mjs --carry-restamp`) and both
migration-reviewer proofs (`write-apply-proofs.mjs --restamp-from <old> <new>`). The carry needs
one commit on top of the reviewed head that only renames that migration and swaps the old stamp
for the new one elsewhere, and every proof still inside its original 24 hours. Anything else
refuses and the full review runs.

**Why.** On 2026-11-04 `20261105200000_product_rate_lock` was approved, then refused at apply
because another session had applied `20261106110000` meanwhile. Restamping it to `20261106120000`
with identical SQL cost a new Sol run (about 15-40 minutes), re-minted reviewer proofs and a
second owner approval. It was the third such collision.

**What this forbids/implies:** Mason's owner approval (`owner-approve-migration.mjs`, his
`I approve`) never carries; a parked migration is re-approved for the new stamp. Destructive-
migration approval is never carried. Every other apply and merge check is unchanged.
## 2026-11-04 — Inventory costing: plan settled before any build

**Source:** Mason, 2026-11-04, a planning session on the research report (PR #1428): "I want to plan and
brainstorm our entire plan before we build anything", then answers to each open question.

**Decision.** For the inventory-costing plan (`docs/plans/2026-07-16-inventory-costing-plan.md`, section 12):
- Only admins see the new cost numbers.
- The holding-cost rate is a flat 10% a year, as an admin setting he can change later.
- Stock is flagged at 270 days.
- No lot tracking; estimated age is enough.
- No freight or rebates for now, so Phase 3 is dropped.
- Special orders show both the booked and the corrected margin.
- The build order is Phase 1 → 2 → 4 → 5.
- Purchases go back through CRX POs and receiving (since June they were made by phone and email).
- Phase 2 starts fresh from a stock count with confirmed starting costs before busy season, with no back-entry.
- Chemical totes are stocked already filled. Bulk storage exists only for fertilizer.
- Stock CRX cannot date because of the June gap shows "age unknown"; admins can bulk-enter an estimated
  received date for it, shown as an owner estimate; after the code check this is each product's starting
  date, with CRX receipts after it added on top (D10, `docs/plans/2026-11-04-inventory-costing-phase1-build-plan.md`).
- After a Sol review of the whole plan: vendor-bill matching moves into Phase 4 (D11), without freight or
  rebates, and every phase stays "simple but practical; this is not a major feature".

**Rule.** Nothing in the plan is built until Mason gives a separate go-ahead for that phase (D1 is still open).
Each phase gets its own plan, Luna review and Sol review.

## 2026-11-04 — A trigger's TRUNCATE event no longer counts as deleting data

**Source:** Mason, 2026-11-04, in the retro of the WP-PM-11a-1 session (PR #1425): "spin up item 2".

**Decision.** `destructiveMigrationCheck` (`.claude/hooks/live-testdata-lib.mjs`) ignores `TRUNCATE`
only where it is an event in a `CREATE [OR REPLACE] [CONSTRAINT] TRIGGER … BEFORE|AFTER|INSTEAD OF … ON`
event list. Such a trigger blocks a table wipe; it cannot perform one. Every real `TRUNCATE`
statement stays destructive: at top level, in a DO block, in an `EXECUTE` string, or beside a
trigger in the same file. A function the migration runs that truncates is still parked by the
data-rewrite check. The destructive-migration approval gate is otherwise unchanged.

**Why.** PR #1425's append-only audit tables use `BEFORE TRUNCATE` triggers, and the owner-approval
screen told Mason that migration "Deletes data: TRUNCATE", which was false.

## 2026-11-03 — A migration's apply accepts a carried-forward Sol proof

**Source:** Mason, about 11 PM Central on 2026-11-03 (session 0beec9c6, after the PR #1389 landing): "Yes, update the rule".

**Decision.** A migration's live apply needs a Sol proof bound to its exact head, which may be
a full Sol review or `node scripts/write-codex-push-proof.mjs --carry-forward` of one after a
conflict-free merge of main. This supersedes "a migration always needs Sol of its exact head"
(ship.md Step 8). No gate code changes: the apply gate's `proofValid` already accepted carried
proofs. A carry with no model call needs every new main change to be plain documentation, since
the PR's own migration is not; any code, database or shared-file change from main gets the
focused Sol collision check.

**Why.** PR #1389 (2026-11-03) waited out five main moves. Each cost a full Sol run plus the
15-minute wait for the Codex GitHub App, about 20 minutes per round, for merges that changed
nothing in the migration.

**What this forbids/implies:** the carry is run before the apply, on the head that will merge.
A conflict, a hand edit in the merge or any doubt refuses the carry, and the full review runs.

## 2026-11-03 — Live smoke chains run byte-exact with Mason's Supabase token

**Source:** Mason, about 7:30 PM Central on 2026-11-03 (session d0657249, retro proposal 1): "Do 1 (approve token)".

**Decision.** `npm run smoke:live` (`scripts/smoke/run-smoke.mjs --live`) may use the Supabase
Management token in Credential Manager to run post-apply smoke chains on live. This extends the
2026-11-02 read-only sweep approval (`docs/manual/SERVICES_AND_ACCOUNTS.md`). It sends only chain
files named in `scripts/smoke/smoke-specs.json`, unchanged, and refuses any file without
`SMOKE_PASS_ROLLBACK`. The requests are not `read_only`, because each chain writes test rows and
then rolls them back with its final error. Agents no longer retype chains into MCP `execute_sql`.

**Why.** On 2026-11-03 (PR #1398) one 15KB chain was retyped by hand. That is the failure that cut
off sweeps and led to `db-sweeps:live`, and a retyped chain can't prove the file itself ran. A
33KB chain also ran from a throwaway script, using the token before Mason had approved it.

## 2026-11-03 — Product Master Wave 3 plan fixes (vendor steps, rate lock split, gates)

**Source:** Mason's in-chat "ok fix all issues" on 2026-11-03, after an independent read-only review
of the Wave 3 plan. The review found the plan behind the built vendor work, two unstated facts, and
start gates that could not be checked.

**Decision.**
- WP-PM-15b is three steps: vendor-only links (#1381, live), the DATA-11 data step (PR #1385), and enforcement.
- An app-only change that makes Vendor read-only on saved products deploys before enforcement applies, so no ordinary write is refused in the gap.
- WP-PM-11a splits into 11a-1 (a new `set_product_rates` writer, the rate lock, the correction operation) and 11a-2 (the setup workbook, without a Vendors tab).
- The lock covers `rate_per_acre`, `rate_unit` and `suggested_rate`, not the label facts.
- WP-PM-10 depends on 11a-1 only.
- The Wave 3 gate is a list of named migrations, the verified vendor data step and a DM-0 gate query, as in mission §5.

**Why.**
- Rate writes reprice customer-facing per-acre prices through `recalc_product_price_per_acre`, so they need previews and approval like price changes.
- No rate writer existed for 11a and 10 to share.

## 2026-11-03 — DATA-11: the minimum vendor link and who gets a preferred vendor

**Source:** Mason's DATA-11 decisions 1–4 on 2026-11-03, as recorded in the headers of migrations
`20261105090000_vendor_only_product_links` (#1381) and `20261105100000_data11_preferred_vendor_links`
(PR #1385). The row list is in his private vault, not here.

**Decision.**
1. A vendor link may name only the vendor. The vendor's item name, number, unit and pack stay blank until known, and are never invented. Such a link is never used for price imports or cost comparisons.
2. Each active product with no link gets a preferred link to the one vendor its vendor text already names.
3. Two products with blank vendor text were assigned a vendor by hand.
4. A product's single existing link becomes its preferred one.

**Why.** Nearly every product lacked the SKU, unit and pack that the existing link writer required, so a full-detail link could not be made without invented values.

## 2026-11-03 — Each `.husky` hook hands off to the worktree's own copy

**Source:** Mason's in-chat "ok do it" on 2026-11-03, after an investigation found 12 desktop-app
worktrees running the main checkout's 132-commit-stale hooks.

**Decision.** `.husky/pre-commit`, `pre-push` and `commit-msg` start by re-running the current
worktree's own `.husky/<hook>` when `test -ef` says git launched a different file (the re-run is
that file, so it hands off at most once; no environment flag can switch it off).
`checkGitHooksInstalled` passes a `core.hooksPath` pointing elsewhere only when those hooks start
with the exact `hookHandOff` lines, are executable, and this worktree's own hooks live in its own `.husky`.
Amends the 2026-08-31 entry below; the shared value is still the relative `.husky`.

**Why.** The Claude desktop app writes `core.hooksPath = C:\CRX_Manager\.husky` into a worktree's
`config.worktree` each time it hands the worktree to a new session, so clearing it never stuck.
Takes effect in an affected worktree once the main checkout's `.husky` has these lines.

## 2026-11-02 — Draft invoice lines keep the EPA number they copied

**Decision (Mason, in chat):** "I’m not worried about it the original epa line can carry". An invoice line keeps the EPA registration number copied when it was made, even while the invoice is still unposted. Only open jobs offer to update after a product label correction (WP-PM-12b).

**Why.** Asked whether unposted invoices should also offer an EPA update after a product correction, Mason chose to leave invoice lines as copied.

**What this forbids/implies:** no "update EPA" offer is built for draft or unposted invoices. Posted invoices never change (2026-10-28). Record map: `docs/reference/product-corrections-record-map.md`.
## 2026-11-02 — Invoice emails ship with server-written text; server-built PDFs are a later project

**Decision (Mason, in chat):** "option A but make sure and note this everywhere so we don't forget it and document well to follow up in separate session with bigger work". KI-97 ships with the email service writing the invoice email's text and Amount Due from the saved invoice and checking the app's summary of its PDF. It does not wait for the server to draw the PDF itself.

**Why.** Codex (Luna) rated the remaining gap a BLOCKER: the PDF file still comes from the sender's app, so a staff member could attach a doctored PDF next to a correct summary. The complete fix means porting about 1,600 lines of PDF code to the server. Holding KI-97 for that would leave the larger, likelier problem live: wrong amounts from a bug or a stale screen. Only signed-in admin or sales staff can send, only to the address on file, and the purchase-order email already works this way.

**What this forbids/implies:** the gap is tracked as `KNOWN_ISSUES.md` KI-98 with a scoped follow-up: build invoice and purchase-order PDFs on the server. A reviewer re-raising "the PDF bytes are caller-supplied" on KI-97 or the PO email should be pointed here and to KI-98, not treated as new. It still counts as a real finding against any change that claims to close KI-98.

## 2026-11-02 — A PR off the Sol list opens ready, not as a draft

**Decision (Mason, in chat, approving a retro proposal):** "yes do item action item 1". A PR that touches no file on `docs/reference/sol-required-paths.md` opens ready once Luna is clean. A PR on the Sol list still opens as a draft and is marked ready once its head is frozen.

**Why.** The 2026-10-19 draft rule existed to cut CodeRabbit review volume, and since 2026-10-30 CodeRabbit reviews only a PR labelled `needs-coderabbit`. An off-list PR is finished when it opens (Luna has already run), so the draft wait only ran CI twice: once without the Windows jobs and again after `gh pr ready`. On PR #1305 (2026-11-02) marking the draft ready while its tests ran cancelled that run and raised a false "failed" alert.

**What this forbids/implies:** every merge gate stays as it was. The Codex GitHub App reviews an off-list PR when it opens. A Sol-list PR keeps the draft, because the Codex App review must land on its finished head before Sol runs. Procedure: `.claude/commands/ship.md` Step 8.

## 2026-11-02 — Mason may turn on auto-merge himself; agents still may not

**Decision (Mason, in chat):** "make it where I can enable auto merge on PR work so I don't have to babysit." The repository's "Allow auto-merge" setting is turned on, so the auto-merge toggle on a PR in the Claude app works. Only Mason turns it on.

**Why.** Waiting for checks to finish before merging meant watching every PR. Once auto-merge is armed, GitHub merges as soon as its required checks (Vercel, lint/type-check/test/build, SQL migration validation) pass. It does not wait for a Sol proof, the Codex GitHub App's comments, a review that asks for changes, or checks GitHub does not require. Arming it is therefore Mason's own decision, made per PR.

**What this forbids/implies:** `pr-merge-guard.mjs` refuses an agent turning auto-merge on (`gh pr merge --auto`, the app's `set_auto_merge` tool, or the GraphQL `enablePullRequestAutoMerge` mutation). Agents may turn it off. Agent merges keep every gate in `.claude/commands/ship.md`. Mason should arm it after the agent reports the PR ready (Sol clean where the Sol list needs it); a commit pushed after he arms it lands on green checks alone.

## 2026-11-02 — Keep the multi-warehouse features; only Main Warehouse is used today

**Decision (Mason, in chat):** Crop RX works out of Main Warehouse only today, but other warehouses are planned. The `warehouses` table and per-location stock rows in `inventory` stay, even though the live `warehouses` table holds only Main Warehouse.

**Why.** A Ponytail audit (2026-11-02) found that the receiving screens offer four hard-coded locations, three of which are not in `warehouses`. Deliveries, jobs, blends and holds read and write Main Warehouse only, and no transfer function exists (`record_inventory_transfer` was dropped in `20260311200000`). So stock received elsewhere could never ship. A live check that day found all stock in Main Warehouse, so no data was harmed.

**What this forbids/implies:** cleanup passes must not delete the warehouse list or per-location stock tracking as unused. Receiving must offer only active rows from `warehouses`; until that fix lands, it does not (KI-85). A second warehouse may be added only together with a stock-transfer function and per-warehouse low/negative-stock alerts: see "Before adding a second warehouse" in `docs/workflows/INVENTORY_RULES.md`.

## 2026-11-01 — Customers see only their own price, and never a tier

**Decision (Mason, in chat):** what a customer is handed shows only the price tier assigned to them, and nothing on it may say Tier 1, 2 or 3. The sales sheet is now made for one chosen customer and shows one "Price" column, from that customer's `assigned_tier`. The printed quote and the year-end customer summary no longer print the tier.

**Why.** Tiers are private: a customer who sees them learns that other customers pay less.

**What this forbids/implies:** no customer-facing document or file may carry tier wording or a second tier's price. A customer with no valid tier gets no sheet, rather than a guessed price. Internal views and internal downloads keep their tiers.

## 2026-11-01 — A product with saved prices opens price-driven

**Decision:** The pricing mode is not stored, so a product opens price-driven when all three prices are saved, even if margins are saved too; margin-driven when it has no prices and all three margins; and with no mode otherwise.

**Why.** Prices are the number customers see, so this default changes nothing until someone edits. A product with only some prices, or with neither prices nor margins, opens with no mode, so someone has to choose before a cost change can rewrite a saved price. Remembering the last mode used would need a change to the live database that Mason would have to approve, so it stayed out of this work.

**What this forbids/implies:** a cost change on a product whose margins used to set its prices now starts on "keep prices", so its margins move unless someone switches the mode. The preview still shows every result before Apply. A change to this default is a new entry here.

## 2026-11-01 — Product Master runs in waves, with a test copy of the app and a CodeRabbit stage

**Decision (Mason, in chat, 2026-11-01: "yes add the missing decisions and the 5 things you suggest and anything I need to do before we start the work").** The mission `docs/plans/2026-10-28-product-master-loop-MISSION.md` and `docs/plans/2026-10-29-product-master-START-HERE.md` now say:
1. **WP-PM-0 lands first:** a private test copy of the app with its own local database, invented data only, localhost only, so agents can save and check real behavior.
2. **One run builds one wave** of the queue; no PR merges during a run, and Mason picks what lands between waves. `/goal` keeps the session working toward a closing line printed in chat.
3. **Sonnet helpers** do searches and doc updates. They never write proof lines or make money or security judgments.
4. **CodeRabbit reviews larger packages after Sol, on the draft PR.** Its free one-time `fix comments` is used only where the final files are off the Sol list and carry no migration. Codex fixes everything else on the same PR. Sol stays before the PR opens; a later listed change is marked owed and re-run at landing, because the proof script refuses a draft.
5. **Row-level lists from live data stay in Mason's private vault,** never in this public repository.
6. **Context size is automatic for a run:** it switches to 800K at the start and back to 300K at the end through the `deep-mode` skill.

**Why.** Deep stacks of unmerged work and Sol proofs that expire before merging would waste the run, and a UI nobody could save in would leave every screen package unproven. Sol reviewed the plan on 2026-11-01 and blocked an earlier version that ran Sol on a draft PR; this is the corrected form.
**What this forbids/implies:** the start of the build still needs Mason's own go. No live write, merge or deploy is authorized by this record. Continuous CodeRabbit autofix and paid CodeRabbit options stay off.

## 2026-11-01 — Sol is cut to the database, logins and money; changelog notes are for migrations

**Decision (Mason, in chat, 2026-11-01: "Yes, all three").** Round two of the harness reduction.
1. **The Sol list shrinks** to the database, logins and permissions, and money and inventory (`docs/reference/sol-required-paths.md`). Dependencies, deployment files and the blanket `src/pages/` entry come off. Pages with no money word in their name that write money, inventory or permissions stay by name (for example `JobDetail`, `Products`, `OfficeCockpit`, `Reports`). This supersedes item 4 of the 2026-10-30 entry below.
2. **Guard files need no Sol:** hooks, the merge and proof scripts, CI workflows and the Sol list itself land on green checks.
3. **Only a migration needs a ledger record at commit time.** Small hook, command, script and test fixes commit freely.

**Why.** Mason spends more time managing guards than building. The list caught 59.8% of the last 500 commits; it now catches about a third. GitHub's ruleset, CI and the database rules remain the wall.
**What this forbids/implies:** the keep list in `AGENTS.md` stays, including the migration-apply proof gate, which still requires exact-head Sol. Accepted risk: a guard, CI, dependency or deployment change, or a page that only reads money or holds no money writes, such as `Jobs`, reaches `main` on green checks with no independent review. Money and inventory rules still live in the database, whose changes stay on the list.

## 2026-10-30 — Any rep may change the booked prices on any booking

**Decision (Mason, 2026-10-30: "any rep may change booked prices on any booking").** On a sent or revised booking, an active sales rep who is not the booking's rep may revise it and change the price of its existing lines. Migration `20261104130000_any_rep_changes_booked_prices.sql` (not yet applied when written) opens `save_quote` for that case only.
**Why.** A booking's price can be corrected when its rep is away, as Convert and Partial Order already allow (2026-10-27, 2026-08-16).
**What this forbids/implies:** the same rules as for the booking's rep: a higher price needs "Grower agreed", every change is recorded under the rep who saved, below-cost approval is unchanged, and the booking and its commission stay with its rep. Everything else on another rep's booking stays owner-only (`QUOTE_PRICE_ONLY_FOR_OTHER_REPS`): quantities, rates, acres, notes, lines, sections, products, customer, tier, planned flag, commission split, expiry and any status change other than sent to revised; drafts and closed quotes stay `NOT_QUOTE_OWNER`. Re-sending and rewinding stay owner-only.

## 2026-10-30 — Product corrections and inactive-stock behavior approved

**Decision (Mason, in chat: "1. Yes / 2. Yes agree").** Admins may complete missing formulation information or correct a verified data-entry mistake through a dedicated reviewed correction. Show the old and proposed values and every affected size; require verified supporting information and a reason; preserve who changed what, historical invoices and posted financial amounts. Use the existing review/update rules for affected open work. A genuinely different formulation needs a separate parent; a wrongly grouped size is moved through a reviewed correction rather than changing its siblings. Ordinary edits cannot bypass the correction process or the rate lock. See grand-plan overlap 13 and PAR-1 acceptance.

An inactive product remains visible in inventory, stock counts, internal reports and historical records, clearly marked Inactive, including when stock remains. Exclude it from customer sales sheets and normal new-quote/new-order selection; server rules refuse new sales until an admin deliberately reactivates it. Legitimate returns and corrections against original transactions remain possible without automatic reactivation. Existing deactivation blockers and stock-on-hand warning remain. See build-sheet WP-PM-3.

These settle the two remaining business questions from the broader plan review. Parent/brand activation order, unit-change prerequisites, the Use Timing compatibility transition and duplicate-lifecycle proof are engineering requirements, not additional unanswered owner choices. Package-specific designs, reviews, data approvals and behavioral proof are still required. This records planning decisions only; it does not start implementation or approve a future live permission/data change.

## 2026-10-30 — Four comparison safeguards approved; publish the documentation

**Decision (Mason, in chat):** "I agree with all 4 points, finalize this and push updated docs" and merge. Require a finite positive comparison rate; use a shared explicitly chosen generic reference set with row overrides identified; invalidate normal comparisons using deactivated references without imposing an in-stock-only rule; evaluate availability/rankability separately for cost, sale price, profit and margin. Unknown price provenance remains unknown. See CMP-2 acceptance for the edge cases.

This authorizes publication of these accumulated planning notes and supersedes the earlier no-push/no-merge instruction for them. It does not start the product build or authorize live data changes. The earlier team review's broader findings are addressed by the later "Product corrections and inactive-stock behavior approved" entry and its package requirements; that does not substitute for implementation review or proof.

## 2026-10-30 — Admin cost and seller-margin comparison for chemical programs

**Decision (Mason, in chat):** compare cost against cost as well as Tier 1 selling price and the other existing selectable tiers. Different product margins must not make the customer selling-price comparison masquerade as a purchase-cost deal. Admins need cost/acre, selling price/acre, profit/acre and net margin for the premix and complete generic program, with separate cost, customer-price and company-profit differences. The app supports company pricing decisions; it does not set prices automatically.

Compute program margin from total revenue and total cost, not the average of component margins, and use revenue as the margin denominator. Explain expenses excluded from this product-margin view. Keep costs and all derived profit/margin results admin-only at the server. Details and a synthetic 10%-versus-30% margin example are in CMP-2. Local plan additions only; no push, merge or build.

## 2026-10-30 — Chemical premix benchmarks and multi-product deal comparison

**Decision (Mason, in chat):** calculate the quantities of selected single-ingredient generics that match a premix's active pounds at the comparison rate, add their same-tier prices per acre, and show premix versus generic price per acre, equivalent premix-gallon benchmark and percentage savings. The gallon equivalent is an economic reference, not the physical generic-mixture volume. Cost comparisons remain separate and admin-only.

Mason also requested selecting multiple premixes or an entire category on one page to find deals without clicking through products. Show each row's rate, generic components, price basis, savings and completeness; allow whole-set sorting and inspection. Incomplete component matches cannot rank as complete bargains, and differing chemistries are not automatically interchangeable. Details and synthetic arithmetic acceptance are in CMP-2 of the grand plan. This is local planning only; no push or merge while Mason adds ideas.

## 2026-10-30 — Fertilizer comparison idea withdrawn

**Decision (Mason, in chat):** "I don’t need fertilizer comparison tool remove that idea." The proposed fertilizer price-per-pound-of-nutrient comparison is withdrawn from CMP-2. The chemical active-ingredient comparison remains in scope.

Existing fertilizer-analysis storage and weight requirements remain part of the earlier product data plan. The clarification that fertilizer Bulk and tote selling prices can differ also remains. No push or merge while Mason is adding ideas.

## 2026-10-30 — Product rollout: everyday products first, careful duplicate merges, comparison after its foundations

**Decision (Mason, in chat: "Yes I agree with all of those mark and note that please").** Build tools for the whole catalog, but first prepare and verify a reviewed list of everyday products through their applicable quoting, ordering, delivery and mixing flows. Track every other product as ready, missing data or intentionally excluded; the full catalog remains in scope. This does not waive package-specific data prerequisites or permit incomplete product data to produce guessed quantities or weights.

Merge straightforward exact duplicates only after Mason's review. Where unfinished bookings, reservations, jobs, orders or returns make a merge complicated, defer it until safe or use a separately reviewed and proven procedure. Preserve historical documents and support legitimate future returns and reversals even after current transactions finish.

The rebuilt Brand vs Generic page follows the parent records, chemistry, weights, brands, trusted rates and relevant use guidance it requires. Optional images, groupings and the return-policy editor do not delay it. CLN-2 still follows the rebuilt page. This refines the 2026-10-29 instruction that comparison comes last.

**Pricing clarification (Mason, same conversation):** chemical bulk and tote selling prices generally match; fertilizer bulk and tote selling prices can differ. Prices remain independent on each sellable size. Do not synchronize them automatically or infer purchase cost from selling price. Prove both pricing cases during the build. No product implementation or live data change is authorized by this record.

## 2026-10-30 — The agent harness is cut back; a short keep list stays

**Decision (Mason, in chat, 2026-10-30: "I want less strict rules so if we need to remove alot of guardrails etc I am fine with some risk, our harness has gotten way to strict and is causing more work than efficiency"; then "Approve the list").**
1. **CodeRabbit threads:** an outdated thread no longer holds a merge, and a resolved thread needs no reply.
2. **Codex may reply on review threads** in plain text (`ghApiIsReviewThreadReply`).
3. **One CodeRabbit review is enough** on a `needs-coderabbit` PR; a later commit needs no new one.
4. **Sol covers only risky files:** money, inventory, the database, logins, dependencies, deployment, and the files that enforce the keep list, including everything Codex is barred from editing (`docs/reference/sol-required-paths.md`; all of `src/pages/` is on it, because a page's name does not show what it calls). This supersedes the 2026-10-07 documentation exemption and the 2026-10-29 "any code change" rule.
5. **The shell-spelling checks are gone** from the push, merge and Codex production guards; plain spellings still fire. Accepted risk: a push or merge hidden in computed text or inline code passes the local guard, and only GitHub's `protect-main` ruleset stops it. Codex can also change guard files through shell commands the plain check does not recognise; those files still need Sol to merge.
6. **`ship.md` and `agent-guardrails.md` are shortened** to current rules.

**Why.** The checks had grown past their value: each new spelling cost review rounds and blocked ordinary work, while GitHub's ruleset (no bypass actors) and CI are the real wall.
**What this forbids/implies:** the keep list in `AGENTS.md` stays: secret protection, no force-push, no direct push to `main`, no `--admin` merges, CI and status checks, the destructive-migration approval, the migration-apply proof gate, and the database rules for money and inventory. Do not rebuild the removed spelling checks without a real incident.
## 2026-10-30 — Record tote-fill quantities before average purchase-cost tracking

**Decision (Mason, in chat, 2026-10-30):** Mason said bulk chemical pricing is tote pricing and deferred to the recommendation. Record shop-fill quantities first; add average purchase-cost tracking after the separate costing foundation is reviewed and activated. This sequences the 2026-10-29 tote-cost decision; it does not cancel it.
**Why.** Staff can record bulk-to-tote stock movements without waiting for the larger costing project. Sale pricing and actual purchase cost are distinct.
**What this forbids/implies:** never claim the quantity-only step tracks purchase cost, alter catalog costs to force matching valuations, or silently hide a catalog-value difference. See `docs/plans/2026-10-29-product-GRAND-PLAN.md` overlap 14 for the safeguards and remaining approvals.

## 2026-10-30 — Stale imported skills are archived, not kept in the active folder

**Decision (Mason, in chat, 2026-10-30: "I approve fix them all", on the harness audit).** The Codex importer's `.agents/skills/source-command-*` folders move out of the active skills folder with `node scripts/sync-agent-workflows.mjs --archive-imported --confirm`, into `.git/crx-archive/imported-skills/` with a restore map. This supersedes the 2026-09-02 "keep them visible, do not delete them" call recorded in `scripts/sync-agent-workflows.mjs`.
**Why.** Codex discovers those folders beside the real skills, and the old copies point at paths that do not exist and carry superseded ship rules. An archive keeps them recoverable without leaving them where an agent can pick them up.
**What this forbids/implies:** never delete these folders by hand or add a blanket ignore. A folder that git tracks, that the generator owns, or that holds a link stays put and is reported. The importer cannot be turned off, so new copies get the same warning.
## 2026-10-29 — A delivery cannot be voided or cancelled while its invoice is active (void the invoice first)

**Decision (Mason, in chat, 2026-10-29: option A, "Require voiding the invoice first").** An active posted, paid or overdue invoice must be voided before the delivery behind it can be voided or cancelled. An unposted invoice (posted, then reversed) also blocks a void; a draft invoice never blocks. Enforced in PostgreSQL by trigger `zz_delivery_void_needs_invoice_void` in PR #1174's migration, not only on the screen.
**Why.** The order-wide delivered cap (to-do 3.2) must not be undone by an admin void that leaves billing above the delivered quantity. Mason chose the simple office rule over building automatic credits.
**What this forbids/implies:** the automatic-credit design in to-do 3.5 is not built and is superseded for now; do not add a silent credit or auto-void of a posted invoice inside `void_delivery` or `cancel_delivery`. Superseding it needs a new entry.

## 2026-10-29 — Shared logs merge themselves; manual-doc stamps are one short line

**Decision (Mason, in chat, 2026-10-29: "Approve package", whose item 1 included fixing the shared-doc clashes; then "Yes continue all planned work till all merged").** `docs/reference/migration-history.md` and this file merge with git's built-in union driver: when two PRs add rows, captures or entries at the same spot, git keeps both. The history title drops its "(latest entry N)" count. Every manual doc's "Last verified" line is one line of at most 200 characters (date and scope); the evidence goes in the PR's `docs/changelog.d/` note, and the old evidence paragraphs moved word for word to `docs/manual/archive/verification-notes-2026-10.md`.
**Why.** Replaying the 73 real conflicted main merges of these two files since 2026-10-20, union merged every one cleanly and kept both sides. The stamp paragraphs (up to 5.8 KB) were rewritten by nearly every PR. Sol reviewed the design (go with changes) and its safeguards are in: `check:docs` fails a migration from 2026-09-15 on with no table row or two rows (union kept two versions, or a row was dropped while prose still names it), and a stamp line that is too long or doubled. The KNOWN_ISSUES/CURRENT_STATE freshness FAIL is unchanged.
**What this forbids/implies:** do not union-merge edited-in-place docs (KNOWN_ISSUES, CURRENT_STATE). Refer to migrations by version, not row number. A union merge is git-clean but still shares the file, so it does not qualify for the clean-main-merge App-wait skip.

## 2026-10-29 — CodeRabbit is optional, money PRs included; Sol runs once, before the PR opens

**Decision (Mason, in chat, 2026-10-29: "i am going to be unsubscribing from coderabbit probably so we need to not force a coderabbit on money and dont force a sol review either in github we need to loosen requirjents and keep that here at the computer pre pr level"; then "Once, before the PR opens"; then, after Sol blocked this change twice for these two points, "Option 1": record both decisions here and re-review).**
1. **CodeRabbit is optional on every PR, money and inventory PRs included.** It is required only when someone adds the `needs-coderabbit` label. This supersedes the 2026-10-21 entry "money and Mason-named PRs need a clean CodeRabbit review of the current head" and the 2026-10-22 one-PR skip waiver it needed.
2. **Sol runs once, before the PR opens, on any change outside the notes folders** (`.md` files in the folders listed in `docs/reference/sol-exempt-paths.md`). A clean Sol proof under 24 hours old of the PR's head, or of an earlier commit on its branch, lets it merge; commits after that proof must be notes-folder files only, otherwise Sol runs again. This supersedes the "exact-SHA Sol review before every merge" line of the relaxed-harness entry below. A PR with a migration still needs Sol of its exact head for the apply gate.

**Why.** Mason is leaving CodeRabbit, so a gate that waits on it would stop money work from landing. A review of the head after every small fix forced repeated Sol runs; one review before the PR, plus a fresh one for any later code change, keeps an independent check on all code at less cost.
**What this forbids/implies:** reviewers must not treat a missing CodeRabbit review on an unlabelled money PR, or an earlier-commit Sol proof followed by notes-only commits, as a gate bypass: both are this decision. Every code, configuration or asset commit still needs a clean Sol proof that covers it, and green CI checks are still required. Never post `@coderabbitai` commands on an unlabelled PR.

## 2026-10-29 — No Codex App wait after a clean main merge; Sol blocked the rest of the "fewer re-reviews" package

**Decision (Mason, in chat, 2026-10-29: "Approve package", then "Do your recommendation" and "Yes I agree with your recommendation" after Sol's two blocking reviews of PR #1206).** From a CI history review (since 2026-10-22, 205 of 702 merges of main into a branch had conflicts and main merges were 40% of follow-up commits), Mason approved five changes. One shipped:
- **No Codex GitHub App wait after a clean main merge.** When the head is a conflict-free merge of main that shares no files with the branch, carries no hand edit and has exactly one split point, Sol does not wait for the App to re-review it. Unanswered App threads on the merge or on the commit before it still refuse.

Dropped after Sol's reviews (Sol is the merge gate; it cannot be waived):
- **Sol reviewing a branch behind main from its split point.** Sol: a change could merge beside newer main code nobody reviewed together with it.
- **Accepting a migration apply on an older Sol base when no migration landed since.** Sol: SQL reviewed against an older main could break newer app code already live.
- **A stale "Last verified" date as a warning.** Sol: it weakens a CI check, which AGENTS.md forbids.

**Why.** Each rule caught rare problems but forced a wait or a re-review on most PRs; the three dropped items each removed a check Sol judged real. The next step is removing the causes of main-merge conflicts (a flaky inventory test, the workflow-map generator, shared docs that collide), so the merge before Sol costs less.
**What this forbids/implies:** the head must still contain the current `origin/main` before Sol, and a live migration apply still needs a Sol proof on GitHub's current base. Do not retry the dropped items without a design that reviews the branch combined with current main.

## 2026-10-29 — A relaxed agent harness: accept holes over false alarms; the stop-word latch is removed

**Decision (Mason, in chat, 2026-10-29: "i am fine with holes i our harness i want it more relaxed than too rigid this has been huge issue for us"; earlier the same day: "I want it to stop blocking on certain words like stop etc or truncate"; then, on the stop latch: "if i want to stopp i just hit the stop button etc, lets not overcomplicate this" and "Yes, remove it").** Local agent guards favor fewer false refusals over closing exotic bypasses. The stop-word hold latch is removed: `hold-latch-prompt` is no longer routed and `hold-latch-guard` is wired in neither the Claude nor the Codex manifest. This supersedes the 2026-10-27 rule that every typed halt word latches.
**Why.** Ordinary sentences, commit messages and searches kept tripping guards (the hold latch, the `truncate`, `path` and `home` words, a program started from a variable), and each false refusal cost more than the bypass it closed. Mason's own message about the latch latched it. The app's Stop button halts a session at once.
**What this forbids/implies:** do not re-add a word-triggered stop latch. Agents still obey "stop", "pause" or "hold on" typed in chat (AGENTS.md). When loosening a local guard, fix plain real-world regressions but name exotic bypasses as accepted holes rather than adding rules for them. Still strict: Mason's chat approval for a destructive, rewriting or access-changing migration (single use, valid 30 minutes after his reply), an exact-SHA Sol review before every merge, no direct push to `main`, secret protection, and the live-database guards.

## 2026-10-27 — Any sales rep may convert another rep's booking; the commission stays with the booking's rep

**Decision (Mason, in chat, 2026-10-27: "any rep converts another rep's booking, and the commission stays with the booking's salesperson").** Whole-booking Convert is no longer owner-only, matching Partial Order (2026-08-16 below). Migration `20261027080400_any_rep_converts_booking.sql` removes the `NOT_QUOTE_OWNER` checks from `_convert_quote_to_order_below_cost_impl_20260810`.
**Why.** A booking stays fulfillable when the rep who took it is away, the same trade-off Mason chose for draw-downs.
**What this forbids/implies:** the order and its commissions follow the booking's own commission split, never the converting rep; do not mint commissions from the caller. Editing, re-sending and rewinding a booking stay owner-only (`save_quote`, `create_quote_version`, `restore_quote_version`); prices only: see 2026-10-30. Drivers and switched-off reps still cannot convert. Do not re-add an owner predicate to Convert without a fresh owner decision.

## 2026-10-28 — Product Master backlog: Use Timing, new-product pricing, deactivation, tier order, return policy

**Decision (Mason, in chat, 2026-10-28, answering five questions on `docs/plans/2026-10-28-product-master-setup-edits-BACKLOG.md`):**
1. **Use Timing.** "Keep it": the generic "Post-Emergence" option stays beside the new Post-Emerge Corn, Post-Emerge Soybeans and Pre-Emerge options (item 1b).
2. **New products.** "No allow to price": new products do not start turned off. Pricing is made easy at once instead: Create Product opens the new product for pricing (item 20).
3. **Deactivation.** "Block open orders warn on quotes": deactivation is refused while a product has open orders (open purchase orders already refuse it), and warns, but allows, for open quotes (item 27).
4. **Tier order.** "Tier 1 is lowest margin": prices rise from Tier 1 to Tier 3. A tier priced below the tier before it is flagged (item 36).
5. **Return policy editor.** "Later" (item 18).

**Follow-up answers (Mason, in chat, 2026-10-28, on `docs/plans/2026-10-28-product-master-BUILD-SHEET.md` section 5: "1.yes add seed and each/unit, 2. Yes 3. Yes. 4. Yes. 5. No"):**
6. **Product forms.** Add "seed" and "each/unit" beside liquid and dry (WP-PM-9).
7. **Other deactivation checks.** Stock on hand, crop programs and scheduled jobs warn but allow (WP-PM-3).
8. **Corrections.** When a product's REI/PHI or EPA number is corrected, open (unposted) jobs offer to update; posted invoices never change (WP-PM-12b).
9. **Delivered but not invoiced.** A fully delivered order that isn't yet invoiced still blocks deactivation until it is invoiced (WP-PM-3).
10. **Use Timing on other categories.** Only Herbicide and Foliar Fertilizer products keep a Use Timing; a category change clears it after a confirm (WP-PM-5).

**Why.** These are Mason's business calls on how product setup should behave. Returns are already on the can-wait list (2026-10-22).
**What this forbids/implies:**
- No auto-deactivated "needs pricing" state for new products.
- Open quotes, stock, crop programs and scheduled jobs warn; they never block.
- Open orders block, including fulfilled ones not yet invoiced.
- Tier-order checks assume Tier 1 is cheapest.
- Posted invoices are never changed by a product correction.
- No Use Timing value remains on a product outside those two categories.

## 2026-10-29 — Product setup by spreadsheet, then lock rates; one product with many vendors; one parent record per chemical; bulk sold by the gallon; a label link; no CFU count

**Decision (Mason, in chat, 2026-10-29: "1. yes, 2. yes, 3. yes, 4. yes", accepting four recommendations; grand plan `docs/plans/2026-10-29-product-GRAND-PLAN.md` overlaps 11 to 14):**
1. **Setup by spreadsheet, then lock.** One setup workbook (separate from the price workbook) sets setup fields, rates and vendors in bulk, each upload through a preview. Rates stay editable there until Mason turns on a database-enforced "Lock rates" switch. **This revises the same day's answer to grand-plan question 2:** the price workbook's rate columns still become read-only, but rates move to the setup workbook instead of leaving spreadsheets.
2. **One product, many vendors.** The vendor is never part of a product's identity. A product lists every vendor it is bought from, with one preferred; a new PO suggests the preferred vendor and allows any other.
3. **One parent record per chemical.** Each sellable size (2.5 gal, 5 lb, 10 lb, tote, Bulk) stays its own product row with its own price, SKU and stock. The values that don't change with size (chemistry, EPA data, rates, weight per gallon, category and the like) are entered once on a parent and reach every size. This moves first in Stage 2, before weight and ingredient entry.
4. **Bulk is sold by the gallon.** One Bulk product per chemical, whatever tote it goes out in. A fixed package sold as a unit (such as a 265-gal no-return tote) stays its own size row.
5. **A label link on every product** (Mason, same day: "add a link to the label online of every product to easily review the label once get the epa number in"). A "Search EPA labels" button opens EPA's label search for the product's (and each brand's) EPA number, built early in the Product Master work; once the label PDF link is saved per EPA number (REG-1), it becomes "View label" and opens that label.
6. **Biologicals store no CFU count** (Mason, same day: "biologicals dont store a CFU count, skip that that isnt registered on product"). This supersedes the August requirement that all biologicals store a CFU figure (PRD B-23).
7. **Categories** (Mason, same day: "yes to both"): a new "Seed" category, and categories become a pick list that only an admin adds to, enforced in the database.
8. **The rate lock can be switched by any admin** (Mason, same day: "admin"), with who, when and a reason recorded each time.
9. **Totes are filled both ways** (Mason, same day: "both"): vendor-filled totes are received as packages; shop-filled totes use a recorded "fill a tote from bulk" step that moves the gallons out of Bulk stock.
10. **No tote deposits or container charges** (Mason, same day: "no they dont").
11. **A rate above the label maximum warns, never blocks** (Mason, same day: "over label rate needs to warn not block"). It needs a recorded reason and shows an "above label rate" warning wherever it is used.
12. **The Brand vs Generic page is rebuilt from scratch after all the other product work** (Mason, same day: "the old brand vs generic page will get completely re done once all of this work is finished"). Until then it stays readable, with its edits turned off once ingredients are entered.
13. **Filling a tote from bulk** (Mason, same day: "Yes, as recommended"): when the system shows less Bulk than the tote needs, the fill warns and goes ahead, recording the shortfall for the next count. A shop-filled tote costs its gallons at Bulk's average cost per gallon, with nothing added for the tote; a vendor-filled tote keeps its received cost.

**Why.** The catalog is mostly empty, so setup has to be fast. Duplicate products per vendor or per size split stock, history and reports, and multiply data entry.
**What this forbids/implies:** never create a second product only to record another vendor. Shared values are edited on the parent, not per size. A tote size never creates a new product. No rate is written while the lock is on, except an admin's single-product edit with a recorded reason. DM-5 (copy from a sibling) is dropped. Nothing is built until Mason says so.

## 2026-10-29 — Product grand plan: ranking, rates leave the price spreadsheet, adjuvants warn, images staff-only, return batches approved first

**Decision (Mason, in chat, 2026-10-29: "1. yes, 2. yes , 3. warn, 4. staff only for now, 5. yes", answering the five questions in `docs/plans/2026-10-29-product-GRAND-PLAN.md` section 10):**
1. **Ranking.** The Product Master work (To-Do 2.10) and the rate rebuild (2.11) rank SHOULD, beside weight and ingredients (2.9). Comparison (2.12), use guidance (2.13) and clean-up (2.14) rank SHOULD after those. Families, the return-policy editor and product images are CAN-WAIT.
2. **Rates leave the price spreadsheet.** From WP-PM-11a until the new rate system is live (RT-4), the price workbook's rate columns are read-only. Rates change only on the product page and through import. *(Revised the same day: rates move to the setup workbook's Rates tab instead; see the entry above.)*
3. **A required adjuvant missing from a quote warns; it never blocks** (USE-2).
4. **Product images are staff only for now** (IMG-1): private storage, not on customer-facing sheets.
5. **Return-policy batches (RET-1, later):** Mason approves the exact list of products and policies before any batch is applied.

**Why.** Product setup and rates feed quoting, which comes before delivery (2026-10-22 priorities). Keeping rate edits in one controlled place stops the spreadsheet from becoming another path the rate rebuild has to undo. A missing adjuvant is advice, not a legal stop. Images have no customer use yet. "No return" starts blocking real returns, so the list is checked first.
**What this forbids/implies:** WP-PM-11a makes the price workbook's rate columns read-only. USE-2 adds no block on quotes. IMG-1 uses private storage. No return-policy batch applies without Mason's approval of that exact list. Nothing is built until Mason says so.

## 2026-10-28 — Product data model: weight per gallon first, at the mixing screens; one value per generic; admin-only comparison

**Decision (Mason, in chat, 2026-10-28: "Yes, go with them", accepting the four recommended answers in `docs/plans/2026-10-28-product-data-model-REFRESH.md` section 2):**
- **Q1, priority.** Density (WP-2) is built before ingredients (WP-1), as one To-Do row (2.9) ranked SHOULD after the before-delivery tier. It moves up only if the 2027-01-01 pilot needs weight-based blending.
- **Q2, where.** The crew sees weight on the job's loader worksheet and the blend ticket, not only on the product page.
- **Q3, brand values.** Each generic carries one density and one ingredient list. Brand-level values wait until blend tickets record the brand.
- **Q4, comparison.** It is admin-only and product against product, starting with cost per lb of active. "Per acre" follows the rate correction.

**Why.** The scale-weight math needs no ingredient data, and a liquid whose concentration is "% by weight" needs density first. Weight matters where the scale is used. Cost is admin-only and one figure per generic (2026-10-15, 2026-10-22).
**What this forbids/implies:** the August build order WP-1 → WP-2 no longer applies; the refresh file's section 3 governs. WP-2 includes the loader worksheet and blend ticket. No brand-level density or chemistry is built until brands are recorded on blend tickets. Non-admins never see the cost comparison. Nothing is built until Mason says so.

## 2026-10-27 — Draft pull requests skip the two Windows CI jobs

**Decision (Mason, in chat, 2026-10-27: draft pushes need not get the full check; once a PR is marked ready, every push needs it).** `ci.yml` skips `phase3c-containment-windows` and `guard-hooks-windows` while a pull request is a draft; marking it ready (`ready_for_review`) and every later push run them. The Linux parts (lint, type check, build, Vitest, regression tests, SQL validation, containment) still run on every draft push.
**Why.** The two Windows jobs add about 10 minutes to every full run (about 25,000 of roughly 81,000 CI minutes in the 31 days to 2026-10-27), and Windows minutes bill double if the repository goes private. Keeping the Linux tests on drafts keeps the "required checks green before marking ready" step in `ship.md` meaningful.
**What this forbids/implies:** on a code change only GitHub's explicit `draft: true` skips Windows; a push to main, an unreadable event or an older trusted classifier runs them. The documentation-only lane also reports `windows_ci=false`, because it skips Windows already. The required check expects the Windows jobs skipped when `windows_ci` is false or `full_ci` is false (an older classifier's documentation-only run emits `full_ci=false` without `windows_ci`, leaving the pre-seeded `true`, so `false:true` is accepted as skipped), and success only for `true:true`. Only a run that included Windows publishes the full-CI proof a later title/body edit may reuse. A draft's green checks do not cover Windows.

## 2026-10-28 — Cost history, gross profit and PO costs are admin-only; rebate programs and customer application rates are office-only

**Decision (Mason, in chat, 2026-10-28: "supplier cost history and gross profit and purhcase order costs are admin only , and admin and sales rep can see rebate programs per customer application rates drivers and applicators cant add those").** Confirms two earlier rules that were applied but never logged (2026-07-20 and 2026-07-27):
- **Admin only:** supplier cost history, gross profit, and purchase-order costs.
- **Admins and sales reps only:** rebate programs and per-customer application rates. Drivers and applicators can't see or add them.

**Why.** Cost and profit are the business's private numbers. Field staff don't need pricing or rebate terms to do their work.
**How it works today:** the read rule for rebate programs and customer application rates is migration `20260727231652_quote_and_rate_reads_office_only.sql` (admin and sales rep). Cost, margin and purchase-order cost were made admin-only by the 2026-10-15 entry below and To-Do 11.3. Write permissions on these tables were not re-checked for this entry.
**What this forbids/implies:** never show these to a driver or applicator through any screen, report, PDF or database call, and a new table or report holding cost, profit or rebate terms needs the same restriction from day one.

## 2026-10-28 — Customer invoices default to Net 30, and the terms can be changed

**Decision (Mason, in chat, 2026-10-28: "customer invoices default to net 30, but when making invoice can me changed, but should be albe to be changed aswell").** A customer invoice's payment terms default to Net 30. Whoever makes the invoice can change its terms (for example Net 15, Net 60, due on receipt or a custom date), and the default itself can be changed, so a customer who always gets different terms doesn't have to be fixed on every invoice.
**Why.** Net 30 is the normal term, but some customers and some sales need different terms.
**How it works today (read from the code on 2026-10-28, not exercised on screen):** the invoice editor starts on "Customer default", which uses the terms saved on the customer (editable on the Customer screen). A customer with no saved terms gets Net 30 (`parse_payment_terms_days` falls back to 30). The field-application invoice starts on Net 30. Both editors let the terms be changed per invoice. The due date runs from the invoice date (2026-09-03 entry).
**What this forbids/implies:** never hard-code Net 30 in a way that overrides a customer's saved terms or the invoice's own choice. Changing a customer's default terms doesn't change invoices already made.

## 2026-10-26 — A pull request may merge behind main

**Decision (Mason, in chat, 2026-10-26: "turn off the branch must be up to date setting first", then "let the merge gates accept a branch that is behind main, keep the migration gate as is").** GitHub's classic branch protection on `main` now has `strict: false` (changed and re-read live 2026-10-26; the `protect-main` ruleset was already `false`). Both agent merge gates accept a head behind main when its clean Sol proof names that exact head, was reviewed against a base the head contains, and GitHub's base has only moved forward from that review base (`proofValidForMerge()` in `.claude/hooks/codex-push-lib.mjs`).
**Why.** Every merge on main voided every other ready PR's Sol proof: the agent had to merge main in, wait for checks, and carry the review forward or re-run Sol, a large share of the merge-gate friction in the 2026-10-26 guard inventory.
**What this forbids/implies:** accepted risk: a PR's own changes merge alongside newer main commits that no review or CI run saw together with them. A new commit on the PR still needs a fresh (or carried) Sol review, and Sol still reviews a head that contains main (merge main in before Sol). Unchanged: the migration landing gate (a live apply needs the head to contain GitHub's base), a direct push to main, and the documentation-only exemption (a behind docs-only PR is caught up first; it needs no Sol rerun).

## 2026-10-26 — One CodeRabbit review per PR: narrow fixes for a minor-only review keep it

**Decision (Mason, in chat: "yes i agree no need to re review coderabbit again if only minor issue found", then "Agreed. Build the one-CodeRabbit-review-per-PR change from plan v4 and ship it through the normal path.").** A money or Mason-named PR keeps CodeRabbit's review across the fixes that answer it when every finding was labelled Minor or Trivial and the fixes stay narrow: only the files holding a finding (at most 60 changed lines), tests (150 lines, 20 deleted) and one changelog entry, pushed before any merge of main, nothing under `supabase/`, CI, agent tooling, dependencies or configuration (full list: `docs/reference/coderabbit-native-review.md` item 8). The merge gates and the migration landing gate check every condition (`readMinorFollowUp()` in `.claude/hooks/codex-bot-review-lib.mjs`). The final exact-SHA Sol review still runs and is shown those fixes. Sol may also run before CodeRabbit's first review.
**Why.** CodeRabbit's allowance is per developer identity and adaptive (Advanced plan: 10 reviews an hour under 50 in 7 days, one an hour at 80+), and every agent posts as Mason. Its dashboard on 2026-10-26 showed 120 reviews in 7 days, a rate of one an hour since 2026-10-20, and 93% of reviews on PRs reviewed more than once, because every fix after a review needed a new one. The plan went through three adversarial Sol rounds (REJECT, REJECT, APPROVE_WITH_CHANGES) before it was built.
**What this forbids/implies:** a Major, Critical or unlabelled finding, a review with no findings, an outside-diff, duplicate or nitpick summary item, a failed code pre-merge check, a merge of main before the fixes, or any fix outside the limits still needs one new full review, and the gate names which condition failed. A failed or cut-short read refuses as unreadable: retry, never spend a review on it. The check guards against mistakes, not an agent deliberately working around it with Mason's authority, like every local gate. It supersedes, for those fixes only, the 2026-10-21 rule below that any fix commit needs one new full review.

## 2026-10-25 — Field staff sent to a job see the entire job; jobs they are not on stay hidden

**Decision (Mason, in the row 11.4 part B session, 2026-10-25: "they should be able to see the entire job" and "and entire ticket none of this needs hidden", then chose "Whole job, others hidden").** An applicator sent to a job, whether as the whole-job applicator, through a per-field dispatch or as a member of the dispatched ground crew, sees that whole job and its ticket while the assignment is current: every field of it, its maps, billing splits and billed customers, and its chemicals. Fields and jobs they are not assigned to stay hidden. Migration `20261026050000` (row 985, PR #1103) widens part A's `_can_see_field` from "the one field of my dispatch" to "every field of a job I am dispatched on".
**Why.** On a split job, a per-field view made an assignee's Chemical Application Report, applicator sheet and loader worksheet list one field's acres beside the whole job's product totals (`job_chemicals` is job-wide), which misstates the rate on an official record and could mislead mixing.
**Which roles:** the job screens (Job Schedule, Dispatch Board, Field View, Record Book) are for admins, sales reps and applicators only (`src/appPages.tsx`), so "field staff" here means applicators. A ground-crew member whose role is driver keeps the crew job, its fields list and map lookups, but not the field tables (`fields`, billing splits, spray-record fields), which, like `fields_select`, require the applicator role.
**What this forbids/implies:** do not narrow an assignee's view to only the field of their own dispatch row inside a job. The assignment window still applies (a cancelled dispatch, one completed more than 7 days ago, a deleted job, an inactive profile or crew ends it), and part C adds the window to the whole-job applicator. Not yet built: dispatch-only assignees still cannot read the job's saved field shares, application records, completion info or attachments (KI-73 "opposite gap"); widening those follows this decision.

## 2026-10-23 — A bulk re-import of a vendor invoice is "already imported" whatever its costs; costs are set in Supplier POs

**Decision (Mason, in chat, 2026-10-23: "Yes. When an admin imports a vendor invoice a rep already imported, treat it as already imported and keep the rep's purchase order; I'll set the real costs in Supplier POs.").** Cost is not part of a bulk-imported vendor document's identity. When an admin imports a vendor invoice a sales rep already imported, the result is `already_imported`, pointing at the rep's purchase order, which stays the only one and keeps its catalog costs (flagged for review). The admin sets the real costs on it with `set_purchase_order_item_costs` (Supplier POs). Migration `20261022100000` (PR #1058, row 978).
**Why.** Since purchase cost became admin-only (row 962) a rep's import carries no cost, so the old cost-sensitive fingerprint refused the admin's import of the same document with `BULK_PO_DOCUMENT_CONTENT_CONFLICT`: safe, but unfriendly.
**What this forbids/implies:** a re-import never changes an existing purchase order's costs, and the import screen tells an admin so. A changed quantity, product, unit or invoice date is still refused, and a lost-response retry under the same key must still carry the same lines, cost included. Do not put cost back into the document fingerprint without a new decision from Mason.

## 2026-10-23 — Sol runs only on a quiet head

**Decision (Mason, in chat: "Go — build the ship.md/codex-review wording change and the Sol pre-flight guard.").** The full Sol review waits until the Codex GitHub App and CodeRabbit are done with the exact head and every finding from them is answered. `scripts/write-codex-push-proof.mjs` refuses to start a full review, spending no Sol tokens, until an open non-draft PR has this commit as its head, the Codex App has completed a review of it (or 15 minutes have passed with none), no Codex App thread on it and no CodeRabbit thread is unanswered, CodeRabbit is not mid-review, and a money or Mason-named PR has its completed CodeRabbit review or Mason's skip waiver.
**Why.** Of the commits pushed after a PR was marked ready (78 code PRs, 2026-10-14 to 10-23), 32% answered the Codex App and 23% answered CodeRabbit; fixes landing after Sol voided its proof and paid for a second full review, and only 2 of 48 Sol proofs were carry-forwards.
**What this forbids/implies:** Sol stays the last review before merge; the merge gates are unchanged. Merge main in before Sol, not after it alongside fixes. A Codex App or CodeRabbit finding that arrives after a clean Sol is still fixed or refuted, never deferred (deferral is a Luna-round allowance only): a wrong one is refuted with evidence and resolved without a push; a right one is fixed and Sol runs again.

## 2026-10-29 — A routine live migration apply accepts reviews up to 24 hours old; Mason's approval keeps 30 minutes

**Decision (Mason, in chat, 2026-10-29: "Yes, as Sol says" — routine migration reviews last 24 hours with fresh checks right before applying, and his "I approve" for data-deleting migrations stays at 30 minutes).** For a NON-destructive migration, the two reviewer proofs and the content-bound Sol proof (`PROOF_MAX_AGE_MS` in `migration-apply-lib.mjs`) and the PR's exact-head Sol proof at the landing gate (`APPLY_SOL_PROOF_MAX_AGE_MS`) are accepted for 24 hours instead of 30 minutes. `scripts/apply-migration-file.mjs` fetches origin just before its gate, which still requires a fetch under 30 minutes (`MAIN_REF_MAX_AGE_MS`). Mason's chat approval of a destructive, rewriting or access-changing migration keeps 30 minutes (`OWNER_APPROVAL_MAX_AGE_MS`). This supersedes the "keep migration apply at 30 minutes" part of the 2026-10-23 entry below.
**Why.** Every proof is bound to the exact SQL and PR head, and the live ledger, pending set, ordering and PR checks are read at apply time, so the 30-minute clock only blocked overnight landing of unchanged work. Sol's plan review (2026-10-29) kept the short window where elapsed time matters: Mason's yes to delete or overwrite data.
**What this forbids/implies:** any change to the SQL or the PR head still voids the proofs; never apply on a fetch older than 30 minutes; never extend the owner-approval window without a fresh decision from Mason.

## 2026-10-23 — A clean Sol review lasts 24 hours while its head and base are unchanged

**Decision (Mason, in chat: "Yes, build the 24-hour Sol window change. Keep migration apply at 30 minutes.").** The merge and push gates accept a clean Sol proof for 24 hours (`SOL_PROOF_MAX_AGE_MS` in `codex-push-lib.mjs`) instead of 30 minutes. A carried-forward proof is held to the same 24 hours counted from the original full review at the root of its chain. A live migration apply keeps 30 minutes: the migration landing gate checks the PR's Sol proof with `APPLY_SOL_PROOF_MAX_AGE_MS`, and the content-bound apply proofs are unchanged. Codex's Claude-review proofs keep 30 minutes.
**Why.** The proof is already bound to the exact head and GitHub's real base, so any new commit or any change to main voids it at once. The 30-minute clock only discarded reviews of unchanged code that waited in the merge queue, and carry-forward could not rescue them ("origin/main has not moved"), so each cost a full new Sol review.
**What this forbids/implies:** a new commit or a moved base still needs a fresh review or a carry-forward; the 24 hours matches the carry-forward source limit, so no review, full or carried, counts for more than 24 hours. This supersedes the 30-minute window named in the 2026-10-21 carry-forward entry below for merges; that entry's other rules stand.

## 2026-10-23 — Field staff keep seeing every team note on the Team Board (for now)

**Decision (Mason, in chat, 2026-10-23: "keep team board — field staff keep seeing all team notes; track narrowing as a separate item").** `team_notes.tnotes_select` stays `is_active_profile()`: applicators and drivers keep reading every team note on the Team Board (`/team-board`, roles admin, sales_rep, applicator, driver), including notes linked to customers, orders and purchase orders. To-Do row 11.4 part A (`20261023090000`, PR #1065) still gates `get_notes_for_entity`, which had no check at all (not even an active profile), so a record's Notes panel follows that record's row security.
**Why.** The Team Board is the shared staff message board; narrowing it changes what field staff see day to day, which is a separate product decision from closing the unchecked function.
**What this forbids/implies:** do not narrow `tnotes_select` or the Team Board for field roles inside row 11.4's parts A–C; narrowing is To-Do row 11.11, and it needs Mason's go-ahead on which notes field staff should see.

## 2026-10-22 — Sales reps keep reading every customer's payment allocations

**Decision (Mason, in chat, 2026-10-22: "Reps can see all payments").** The SELECT side of `allocation_sets`, `invoice_line_allocations` and `order_line_allocations` stays as it is: any active admin or sales rep reads every customer's payment allocations (amounts, which invoices a payment covered), through the unchanged `*_select` policies `(is_admin() OR is_sales_rep())`. Migration `20261022040000` (PR #1026, row 970) removes only direct writes.
**Why.** It matches the decision that reps work any customer (2026-10-09, PRs #907 and #913). The live hole was reps WRITING fake allocations, not reading real ones.
**What this forbids/implies:** do not narrow these three SELECT policies to the rep's own customers without a new decision from Mason. Writes stay RPC-only (`src/__tests__/paymentAllocationWriteLock.test.ts`).

## 2026-10-22 — Mason can skip CodeRabbit on one named PR (`skip coderabbit #<PR>`); forgery risk accepted

**Decision (Mason, in chat, 2026-10-22).** "allow me to tell the session to skip coderabbit even if it is money and the
LLM accept my command"; then, choosing the narrower form, "make sure we set that up for the Per PR version before merge,
dont grant that session 24 free on any other pr"; then, after the final Sol review rated the forgery path HIGH, "I accept
the risk". A message from Mason that starts with `skip coderabbit #<PR>` waives the money-PR CodeRabbit review for that
PR only, for merges and migration applies run from that session, for 24 hours (`use coderabbit` cancels). PR #1035.
**Why.** A money PR could sit for hours waiting on CodeRabbit's roughly one-review-an-hour limit, and earlier that day
#1020 and #1006 had to be applied by hand because only the merge side could be skipped.
**What this forbids/implies:** the waiver waives only the missing review: the exact-SHA Sol review, every required
check, and replying to and resolving every CodeRabbit thread still apply, and a failed requirement read still refuses.
It is bound to the session and to the PR GitHub resolves on github.com in this repository. **Accepted risk:** like the
`I approve` reply, nothing stops an agent that deliberately forges a waiver (running the prompt hook by hand with a made-up
message): agents run on Mason's PC with his permissions. The per-PR form limits a forged waiver to the one PR it names.
The final Sol review keeps blocking on this, so #1035 is merged by Mason by hand. Rules:
`docs/reference/coderabbit-native-review.md`.

## 2026-10-22 — Generic products: price and cost stay on the generic; the delivered brand is picked at loading, delivery first

**Decision (Mason, in chat, 2026-10-22, after asking how to price off "Generic roundup 5.4#" while delivering one of many brands and logging each one's EPA number. Claude recommended building delivery capture first and keeping one cost on the generic, with the loader picking the brand. Mason replied: "write the step 1 build plan (brand list with EPA numbers, pick the brand at delivery, print it on paperwork) ... Go with your recommendations on cost and who picks the brand").**
1. Quotes, prices, orders and invoice amounts stay on the generic product, as August T-6 already said. **Cost also stays one figure on the generic**; brands carry no cost in step 1.
2. **Whoever loads the truck picks the brand, and it is required** for any delivered line whose product lists brands. With no warehouse role, that is the assigned driver, or an admin or rep. A split line records each brand and its amount. An unlisted brand is typed in with the EPA number from the label and never stops the truck; an admin decides whether it joins the product's list.
3. **Delivery capture is built first (step 1); brand at receiving and stock by brand come in step 2.** This reverses the order of the August plan, which made receiving the required capture point (PRD 1.9a-i, D-13).
**Why.** The EPA number that matters on a regulated record is the one on what was delivered. Today the delivery receipt shows none, delivery invoices store none, and the restricted-use (RUP) register records the generic's number. One cost on the generic avoids per-brand cost before stock is counted by brand.
**What this forbids/implies:** step 1 can't refuse a brand that isn't in stock. Until step 2 adds the stock check, the picker lists only currently sourced brands, plus a typed "Other brand" that an admin reviews. Plan: `docs/plans/2026-10-22-product-brands-step1-PLAN.md`; To-Do row 2.8, ranked **SHOULD for now** (Mason, in chat, 2026-10-22: "No, rank 2.8 as SHOULD for now", declining the recommended MUST).

## 2026-10-22 — Day-one priorities: before-delivery work first; field invoices, returns and rep-only rules wait; two applicators per job

**Decision (Mason, in chat, 2026-10-22, reviewing the day-one list, now `docs/manual/TO_DO_LIST.md`).**
1. "i need everything built that is quoting, invoice, inventory (so i know wha to order) cost tracking, product pricing etc all things that need done before delivery." That work is built first.
2. "field application, job and blend ticket invoices are not musts, they are least important and are last thing to get built in the system." They keep working as they do today; their remaining work (job and blend-ticket caps, the field-invoice credit, the CRX-LIFE-001 sign-off) is built last.
3. Returns must eventually fix the stock as well as the money, and stay listed as "sitting at farm" until picked up. Then: "returns are not important either it can wait especially the sitting at farm."
4. "we should be able to apply a job to multiple applicators incase there are 2x applicators working the same job together."
5. "there are no regular reps yet so not very important on what reps can and cant do yet."
**Why.** These match how the business will actually run on 2027-01-01. Pricing, cost and stock decide what is quoted, ordered and billed; field applications are a smaller, later part of billing; returns are rare at the start; two applicators often work one job; and no regular sales rep has an account yet.
**What this forbids/implies:** the day-one list gets a build order. First come the pricing-plan slices 0–6 and 8 (new section 0), the sent-quote price lock and quote line identity, admin-only cost, knowing what to order (reorder points, net position, purchase orders), quoting, orders and invoicing. Section 5 and all of section 7 (returns, including the not-yet-built "sitting at farm" pickup tracking) are CAN-WAIT. Returns keep working as today: return statuses are requested, approved, received, credited, rejected and cancelled, and stock comes back only at "received". Cost freshness (pricing slice 7, parked 2026-10-14) was put back to Mason as a question.
**Approved (Mason, in chat, 2026-10-22: "Approve the revised day-one list. Yes, un-park the small cost-freshness part (as-of date and stale-cost report). Names: not chosen yet.").** The day-one list, its ranking rule, ranks and build order are approved, which meets the goals doc's 2026-10-31 checkpoint. The small part of cost freshness (an "as of" date on each cost and a stale-cost report) is un-parked and MUST. The supplier-evidence rollout stays parked. The senior developer, the bookkeeper and the pilot owners are not chosen yet.
**Renamed and the old list folded in (Mason, in chat, 2026-10-22: "yes fold it all in. but we dont need bank reconciliation, 1099 remove that, remove reading vendor bills automacitliy, profit per field can be removed aswell, category remap we probably need to do sooner maybe").** The list is now `docs/manual/TO_DO_LIST.md`, the CRX Manager To-Do List. Every still-open item from the old root `TODO.md` (2026-09-27) was checked against the code and folded in: two MUST rows (6.7 payment dates on Chicago's date; 8.4 a live proof of the commission "as of" report), 28 SHOULD rows, the rest as CAN-WAIT or tooling, and five new questions for Mason. **Not doing, for good unless Mason asks:** bank reconciliation, 1099s, reading vendor bills automatically, and profit per field. The product category remap moved up to SHOULD (row 0.12). Two named applicators on one field (row 11.6) is SHOULD for January 1, using a crew as the workaround, and MUST before spring application season: a job has one `applicator_id`, and `job_location_dispatches` allows one applicator or one crew per field. Rules that only limit sales reps (admin-only commission splits, reps read but cannot change other reps' invoices, own-name on every path, rep-written RUP register rows) are CAN-WAIT, and become MUST before the first regular rep gets an account. Rules that also cover drivers and applicators (admin-only cost and margin, private photos, applicator field access) stay MUST. This changes the order of work in the 2026-10-13 goals doc, not its scope.

## 2026-10-21 — CodeRabbit makes no automatic reviews

**Decision (Mason, in chat, 2026-10-21: "Yes turn off auto review", after the coordinator relayed his "Yes turn off auto code rabbit reviews").** `.coderabbit.yaml` sets `reviews.auto_review.enabled: false`. CodeRabbit reviews a PR only when an agent posts `@coderabbitai full review`, which the 2026-10-21 rule does once per head on a money or Mason-named PR. Marking a PR ready no longer starts a CodeRabbit review; it still starts the Codex GitHub App's.
**Why.** The plan allows about one CodeRabbit review an hour. Every PR marked ready, documentation and tooling ones included (for example #1019 on 2026-10-21), used up a slot that a money PR then had to wait for. CodeRabbit's documentation says a manual request works "regardless of any auto-review configuration" (docs.coderabbit.ai/configuration/auto-review, checked 2026-10-21).
**What this forbids/implies:** ordinary PRs get no CodeRabbit review; they still need the required checks, the Luna rounds, the Codex GitHub App's comments handled and, except documentation-only changes, the exact-SHA Sol proof. The money and Mason-named rule and its merge-gate enforcement (`evaluateCodeRabbitRequirement()`) are unchanged. `.github/scripts/coderabbit-final-review.test.cjs` pins `enabled: false`, so switching automatic reviews back on needs a reviewed change. **Accepted gap (Mason, in chat, 2026-10-21: "Accept the gap").** The final Sol review of #1022 blocked it as high severity: the gate finds money PRs by a file-name word list, and automatic reviews were the only CodeRabbit cover for money code in a generically named file (`src/lib/math.ts`). Mason accepted losing that cover, chose to keep automatic reviews off, and merges #1022 by hand. Such a file still gets the exact-SHA Sol review, and the agent adds the `needs-coderabbit` label when it knows the PR touches money.

## 2026-10-21 — Money and Mason-named PRs need a clean CodeRabbit review; agents request it

**Decision (Mason, in chat: money PRs and high back-and-forth PRs need a clean CodeRabbit review on the current head as well as a clean Sol; then, in this session, "Yes, approve" with the scope "Money and when i request any session that i want it ... just allow me to tell a agent to get a coderabbit review").** A PR that touches money, invoices, payments, inventory, or costs in any way (code, database, or workflow; when unsure, it qualifies), or one Mason asks a session to have reviewed, merges only with a clean CodeRabbit review of its current head plus the clean Sol. The agent posts `@coderabbitai full review` itself, once, after the head is frozen and every required check is green, and only if CodeRabbit has not already reviewed that head.
**Why.** Mason wants a second independent reviewer on the riskiest changes, and does not want to post the request by hand. CodeRabbit allows only a few reviews per hour, so the request is limited to one per head.
**What this forbids/implies:** on a rate-limit reply, wait the stated time, then post once more only if the head is still unreviewed; after that, report the PR stuck. Clean means every comment was refuted with evidence cited in the reply and needed no change, replied to and resolved (Sol sees only the code, not those replies). Any fix commit, including a documentation or configuration one, moves the head: Sol re-runs (carry-forward covers only a merge of main) and one new full review is requested; if that review still needs code changes, stop and hand over. A merge of main alone keeps an earlier clean CodeRabbit review (Mason, 2026-10-21, "go with recommendations"). The merge gates and the migration landing gate enforce the rule (Mason, "Build the merge-gate enforcement into #1009", after the final Sol review refused a written-only rule): a PR qualifies by its files or the `needs-coderabbit` label, which the agent adds when Mason asks for a review, and needs CodeRabbit's own "Review completed" commit status on its head. The gate finds money PRs by a file-name word list, so money logic in a generically named file can pass it; Mason accepted that gap ("money only, accept the gap", 2026-10-21) rather than gating every `src/` change, after the final Sol review raised it — the agent adds the label for such a PR. After the final Sol review kept finding further cases of the same file-classification family (agent safety tooling outside `src/`) and the Codex GitHub App noted that a commit status is not bound to one PR, Mason chose to merge #1009 by hand with those limits documented ("I'll merge it", 2026-10-21) rather than widen the gate further or drop it; the agent merge path stays locked to a clean Sol proof. A qualifying PR waits for an automatic review still in progress, drops `docs(` from its title, and is reported stuck after a second request gets no review. Every other PR keeps the 2026-10-19 advisory rule below, with no `@coderabbitai` commands. Rules: `docs/reference/coderabbit-native-review.md`.

## 2026-10-21 — Split returns are built before split billing to a landlord ships (supersedes "accept the gap" the same day)

**Decision (Mason, in chat: "Build split returns first").** Split billing to a landlord (`20261021150000`) ships only together with the split-aware return path, in the same PR #1010: `20261021155000_split_payer_return_credit` lets a field owner billed through a split return its billed share and receive its own return credit, caps every payer at its own billed share of a split line, and lets a return credit memo through the split-order invoice guards only inside the credit's claim.
**Why.** Sol re-ran with the acceptance below recorded and still blocked PR #1010: once a landlord pays a split invoice there was no way to credit it for returned goods, and voiding and re-splitting works only while the group is unpaid. Building the path also fixed a gap found on the way: no return on a split order could be credited at all, even the order customer's, because the split-order guard refused every posted credit memo without a split group.
**What this forbids/implies:** `20261021150000` is not applied without `20261021155000` (they apply in that order, from one PR). On a split order every payer, the order's customer included, returns only what its own posted invoices billed, priced from its own billed cents; a return credit memo for another customer, or on a split order, is created only inside `issue_return_credit`'s claim. The acceptance below no longer applies once that migration is live.

**Superseded, kept as history (Mason, in chat: "Accept split gap for now").** Migration `20261021150000_split_invoice_cross_customer_lineage` (PR #1010) may ship although a field owner it bills (a customer other than the order's, such as a landlord) cannot get an order-backed return credit. The return paths require the return's customer to equal the order's (`RETURN_ORDER_CUSTOMER_MISMATCH`), and a credit memo issued to the order's customer cannot be applied to the field owner's invoice. Until a split-aware return path ships, a field owner's share is corrected by voiding the unpaid split group (`void_invoice_group`) and splitting the order again.
**Why (superseded).** Sol's merge review of PR #1010 rated the missing path HIGH. Before the migration such a split could not bill the field owner at all (it rolled back with `INVOICE_ORDER_CUSTOMER_LINEAGE_INVALID`), and PR #1006 needs it so a split order keeps an invoice path. The return paths refuse rather than credit the wrong customer, and live had no allocated orders and no split invoices when this was decided.
**What this forbade/implied (superseded):** the split-aware return path (a return for a split invoice's customer, capped at that customer's billed share, credited to that invoice) was an open follow-up in `KNOWN_ISSUES.md`. A paid split invoice for a field owner has no return-credit path until it ships. This acceptance covers only that gap; every other lineage refusal stands.

## 2026-10-21 — A moved main carries a clean Sol review forward instead of buying a new one

**Decision (Mason, in chat: "go with carry-forward").** When another PR lands after a PR's clean Sol review, the agent merges the new main into the branch and runs `node scripts/write-codex-push-proof.mjs --carry-forward` instead of a second full Sol review. It carries the review with no model call only when the two sides share no files and one side is plain documentation (the Sol-exempt definition, which excludes every rule file); two code or configuration changes always get the check, even in different files (Mason, "do your recommendation", after Sol rated the code-vs-code free carry HIGH); otherwise it runs a focused Sol collision check; it refuses (full review) when the merge had conflicts, carried any other edit, or the original full review is over 24 hours old.
**Why.** Main took 81 merges in the week to 2026-10-21. The proof is bound to one head and one base, so every landing voided every waiting PR's Sol review and parallel sessions kept cancelling each other's paid reviews. CodeRabbit was not the repeat cost: it reviews a PR once since 2026-10-19.
**What this forbids/implies:** the carried proof never claims a full review ran (`codex_ran: false`), is minted only by the protected wrapper, and still binds to the exact head and GitHub's real base with the 30-minute window; CI must still be green on the merged head. Only a docs-only side carries free, because two code changes in different files can still clash in meaning (a quote screen and a shared money helper); those always get the collision check. A commit with any change beyond the merge of main still needs a fresh full Sol review.

## 2026-10-20 — Report grouping look-alikes may be reviewed actor-forgery exceptions (reverses 2026-09-02)

**Decision (Mason, in chat: "Yes mark them as reviewed").** The actor-forgery sweep's name-pattern collisions on the report grouping setting `p_group_by` (`get_gross_sales_report`, `get_profitability_report`, `get_sales_summary_report`) are recorded as reviewed exceptions in `scripts/db-invariant-sweeps/allowlist.json`, instead of staying visible. This reverses the 2026-09-02 call recorded in `predicates/actor-forgery.sql` and `docs/audits/2026-09-02-actor-forgery-predicate-triage.md` ("fix the checker rather than add exceptions"). It also ratifies the two entries PR #850 added on 2026-09-30 without recording a reversal.
**Why.** In September an exception matched on the function's name alone, so it could hide a later real change. Since 2026-09-30, every actor exception is bound to the exact live definition, owner and EXECUTE grants of the function and each helper it relies on. Any edit brings the flag back for a fresh review. With these known false alarms cleared, the sweep can come back clean, and a real new flag stands out. `p_group_by` is a text grouping choice on read-only reports, not an identity (live review in PR #972).
**What this forbids/implies:** this covers only these three reviewed, fingerprint-bound report entries. It is not a general licence to allowlist name collisions: every other row still needs its own live `pg_get_functiondef` review, and a real hole is never allowlisted. The comment in `predicates/actor-forgery.sql` stays as written, because editing it would change the predicate's guard fingerprint; this entry supersedes it. Do not re-ask.

## 2026-10-19 — CodeRabbit becomes advisory: one review per PR, no approval required to merge

**Decision (Mason, in chat: "Let's cut coderabbit volume and I want to change GitHub rule and not force to have a review").** CodeRabbit reviews a PR once, when it is marked ready, and never re-reviews later pushes. It skips PRs whose title contains `docs(`. It no longer approves or requests changes (`.coderabbit.yaml`: `request_changes_workflow: false`, `auto_incremental_review: false`, `ignore_title_keywords`). Mason removes the `protect-main` ruleset's required approving review himself. The agent merge gates and the migration landing gate stop requiring CodeRabbit's APPROVED verdict.
**Why.** CodeRabbit was the landing bottleneck and cost more than Mason's Claude plan, because every push bought a fresh paid review and every merge waited for its approval. A sample of the 15 PRs merged before this change showed it still finds real bugs after the Luna rounds (for example, commission sums not in integer cents, PR #957), so it stays installed as a once-per-PR second opinion. The exact-SHA Sol review remains the required independent review for every change except documentation-only ones.
**What this forbids/implies:** a merge needs every required check green, no CHANGES_REQUESTED review, the head containing its base, the `--match-head-commit` pin, and a fresh exact-SHA Sol proof (documentation-only changes skip Sol). If CodeRabbit reviewed, the agent fixes or refutes every comment and resolves its thread before the merge (`.claude/commands/ship.md` Step 8); both merge gates deny while any CodeRabbit thread on the PR is unresolved. The agent never posts `@coderabbitai review` to buy a re-review. A documentation-only PR now merges with no outside review at all. Notes CodeRabbit leaves only in its review summary (nitpicks, outside-diff remarks), with no comment thread, stay a written rule: the agent handles them, and no code check gates them (Mason, 2026-10-20, "do your recommendation", after Luna raised it in three rounds; the old approval rule did not gate them either). Accepted loss: CodeRabbit's "Edit to an already-applied migration" check no longer blocks; Sol (required for every migration change) and the CI migration check remain. This supersedes the 2026-09-26/27 rule that CodeRabbit's exact-head approval gates every merge, and the "approving review" premise of the entry below.

## 2026-10-19 — Guard-file edit prompts stay; their removal is split into its own PR

**Decision (Mason, in chat: "Split it").** On 2026-10-18 Mason approved removing the Edit/Write prompts on guard files, settings, workflows, Husky and `package.json` ("Change permissions to not always prompt me allow it"). Sol's merge review of PR #956 then rated that HIGH, so PR #956 keeps those prompts (the 2026-09-26 choice "A") and the removal moves to its own PR for Mason to merge himself if he still wants it.
**Why.** Without the prompts a session could edit a merge or push guard, act, and restore the file before any PR diff showed it.
**What this forbids/implies:** `scripts/check-agent-guidance.mjs` keeps requiring an Edit/Write prompt on every production-gate file until Mason merges that PR.
**2026-10-20:** that PR is open as a draft (`claude/guard-file-prompts-removal-20261020`): it removes every Edit/Write entry from `permissions.ask` and restores the pin from `824061121`. It is Mason's to merge; once merged, the 2026-10-18 removal stands.

## 2026-10-19 — PRs open as drafts; review fixes and documentation records are batched to save CodeRabbit reviews

**Decision (Mason, in chat: "add the drafts-until-done and batch-the-docs-PRs rule to the project instructions and ship it").** Every PR except an emergency rollback opens as a draft and is marked ready (`gh pr ready`) once, when its head is frozen and its checks are green. All fixes for one review round go in one push. The documentation-only records one session produces go in one PR.
**Why.** A read of the 200 PRs merged from 2026-09-02 to 2026-10-18 (GitHub API: each PR's reviews, comments and commits; see PR #961) found about 846 CodeRabbit review events, roughly 125 a week. That use dropped the Essentials plan's allowance to 1 review an hour. On 2026-10-19 Mason moved CodeRabbit to the Advanced plan (PR #961's review reported 10 reviews an hour); the batching rule stays, because heavy weeks still lower the allowance. PRs that hit the limit took a median of about 25 hours to merge, against about 4 hours for the rest. The 42 documentation-only PRs alone used 213 review events. CodeRabbit stays required: in that period it found about 28 Major issues in app and migration code, including a missing `SECURITY DEFINER` on a money migration helper (#942) and floating-point cents on invoices (#908).
**What this forbids/implies:** CodeRabbit is not excluded from `docs/`, because the 2026-09 review of PR #441 found automation-read files there and GitHub's `protect-main` ruleset needs an approving review to merge. Agents cut review volume instead. The procedure is in `.claude/commands/ship.md` Step 8.

## 2026-10-18 — Guards narrowed to what they protect

**Decision (Mason, in chat: "Yes revised plan", after an independent adversarial review).** Mason's "stop" hard-blocks outward actions (push, merge, PR publishing, migration apply, deploy, live SQL writes) and the destructive local commands autopilot already denies; ordinary edits and commits only warn. The merge and push gates refuse run-time text and fed interpreters only when the command could reach a merge, a push or a GitHub call, keeping one deliberate over-refusal: a run-time-built program name, or such code showing a gated word or obfuscation. The review proof guard protects the review-state directory, the worktrees and every trusted file by name, not any command mentioning `.claude`. The retired maintenance-producer rule is removed.
**Why.** These refusals blocked safe work far more than they protected: about 86 sessions at the merge and push gates, 34 at the review proof guard, and whole sessions frozen by hold-latch misfires.
**Operative rule:** a guard hard-blocks only what is irreversible or outward-facing, plus shell writes to the protected proof, approval and guard files, plus that stated merge/push over-refusal (a speed bump, not proof of an outward action). Local edits and commits warn; anything matching no deny or warn rule (reads, tests, notes) is allowed. Detail: `docs/reference/agent-guardrails.md`, "Guard narrowing".

## 2026-10-15 — Quotes follow the own-name rule; season rollover keeps the original rep

**Decision (Mason, in chat: "Yes — quotes follow the own-name rule. On season rollover, keep the original rep on the new quote.").** A sales rep records only themselves, or no one, as a quote's salesperson; admins name anyone. Rolling a quote over to the next season keeps the source quote's salesperson, even when another rep runs the rollover.
**Why.** The same own-name rule as invoices, orders and blend tickets (2026-10-13). Rollover is a copy of an existing quote, not a new naming, so it keeps whoever the quote belonged to.
**What this forbids/implies:** `20261015200000_quotes_rep_own_name.sql` (migration-history row 948; applied live 2026-10-15 19:34 UTC, PR #938 merged as `1673d5b58`) enforces this with trigger `quotes_guard_rep_salesman_20261015`; only `rollover_quote_to_season`'s own marked insert may carry another rep's name. Do not ask Mason again about quote salesperson or rollover. Source: `docs/changelog.d/2026-10-15-quotes-rep-own-name.md`.

## 2026-10-15 — Goals 2 and 3 settled item by item; cost and margin are admin-only; order split billing is in, field split billing and blend pricing are future work

**Decision (Mason, in chat, after an item-by-item walkthrough checked against `7cd781f77`).** Goals 2 and 3 are settled as follows:
- **Cost and margin are admin-only**, even on a rep's own invoices and quotes. This supersedes the 2026-10-14 Goal 1 answer that reps keep them.
- **Commission splits:** only an admin sets a new customer's split. Admins get a job/order split editor that recalculates unpaid commissions.
- **Order and delivery split billing must work now**: landlord, partial delivery, and the "Bill Split" card. This supersedes the 2026-07-17 operative rule ("do not extend or newly depend on the order-side engine") for order and delivery billing. The live per-line field-app split billing stays as it is. **Future work:** further field-application split billing and blend-ticket quote-line pricing.
- **Completing a delivery needs a signal**, with a paper-ticket fallback; offline queueing of *new* completions is dropped. Completions already queued when this ships are synced safely or shown to the office, never discarded. **No Chem Man features**, only a narrow block on CRX credits for the 53 Chem Man-billed deliveries.
- **No sales tax is charged on anything.** **Commission already paid on a returned or credited sale is deducted from the next payout.**
- **Also agreed**, including every change from an advisory Codex `gpt-6.1-sol` review: no billing before delivery, posted invoices credited and never cancelled, recorded refunds, typed charge lines, an admin-only field-invoice credit, a November–December real trial and a pilot emergency brake. Full list: section 4 of `docs/plans/2026-10-13-direction-and-goals.md`.

**Why.** Mason wanted to agree to every change before it is built.
**What this forbids/implies:** the Goal 1 cost work refuses reps too; Goal 3 builds order split billing but none of the deferred items; Goal 5 is a signal check, not offline sync. Do not re-ask these questions.

## 2026-10-14 — Goal 1 security: no photos in customer receipts; applicators see a job's fields for 2 days after it is done; reps keep cost and margin (item 3 superseded 2026-10-15)

**Decision (Mason, in chat: "1. No photos needed in emails 2. Just do 2 days 3. Yes", then "Option A"; business choices the Goal 1 fixes in `docs/plans/2026-10-13-direction-and-goals.md` could not make alone).**
1. The customer delivery receipt email carries **no delivery photos**: delivery, receiving and team-note photos are private staff records (2026-10-13), and an emailed link works for anyone holding it.
2. An applicator keeps seeing a job's fields for **2 days** after it is done, then loses them (today: forever on a whole-job assignment, 7 days on a location dispatch).
3. Sales reps **keep** product cost and margin (the quote builder relies on it). **Superseded 2026-10-15** (entry above): cost and margin are admin-only, reps included.
4. **Accepted limitation:** a staff member allowed to view a photo can still deliberately mint a temporary share link through the storage API (ordinary app use never does); an Edge Function serving the bytes is the known fix. Until step 2 the three photo buckets stay public, so anyone holding a photo's public URL can open it; step 2 (a later migration, once the session-download app is live and old installed copies have updated) makes them private.
**What this forbids/implies:** every receipt path (`src/lib/deliveryCompletionEmail.ts` and both inline copies in `DeliveryDetail.tsx`) drops photos and never adds a link; do not reopen the share-link limitation without Mason; every applicator path (whole-job and dispatch) uses the 2-day window; the cost fix hides cost and margin from everyone but admins (2026-10-15; first written as drivers, applicators and commission-recipient profiles only).

## 2026-10-14 — Order invoices carry only the rep's own name; a completed delivery's automatic split keeps the order's salesperson

**Decision (Mason, in chat: "Do the invoice fix", then "Option A").** When a sales rep turns an order into invoices, the invoice's salesperson is the rep, or no one; a rep may not name another person, and a blank salesperson may not resolve to another rep through the order. Admins may name anyone, and reps still invoice any customer. The one exception: when a rep completes another rep's field-allocated delivery, the automatic split drafts keep the order's salesperson, as before (Option A, chosen over refusing them and leaving the split to the office).
**Why.** The invoice's salesperson decides who may read it, so naming another rep handed them the invoice. This is the own-name half of "Sales reps work with ANY customer; rep scoping is dropped" (2026-10-13) and of "CRX-LIFE-001 lands as scoped; rep scoping of the order-invoice RPCs is the next change" (2026-10-06), which still stands. Sol's review of PR #928 showed that a rep could reach another rep's name through a blank salesperson on an order naming that rep, so the blank case is tested too.
**What this forbids/implies:** `20261014210000_order_invoices_rep_own_name.sql` enforces this (applied live 2026-10-15 08:05 UTC from PR #928, merged as `7cd781f77`; `docs/reference/migration-history.md` row 945 records it) in `create_invoice_from_order` and `create_split_invoices_from_order` (`SALESMAN_SCOPE_DENIED`, the `save_invoice` code); `complete_delivery` marks its own automatic-split call so that exception cannot be claimed by a browser request. Still open: reps can record another salesperson on an order or a blend ticket, and the blend-ticket invoice path has no own-name check (`KNOWN_ISSUES.md`; Goal 2's "own-name everywhere"). Do not ask Mason again about the delivery exception. Source: `docs/changelog.d/2026-10-14-order-invoices-rep-own-name.md`.

## 2026-10-15 — Stripe for card/ACH; stay on QuickBooks Desktop; stock shortages only warn, never block

**Decision (Mason, in chat, goals-plan questions 6a-6c: "Stripe will be card/ach processor, not sure on quickbooks we will stay with desktop quickbooks i imagine, stock shortage should only warn never block, hardcode this in decisions").** Stripe is the card and ACH processor (6c). The books stay in QuickBooks Desktop (6a; still ask the accountant to confirm our Desktop version stays supported). A stock shortage only warns and never blocks a delivery (6b). This is permanent, not an interim policy.
**Why.** Stripe's hosted payment page keeps card and bank details out of CRX, and most company data already lives in Desktop. Mason does not want a shortage to stop a delivery.
**What this forbids/implies:** no agent adds a hard stock-shortage block on deliveries; shortages stay visible warnings with an owner (`docs/plans/2026-10-13-direction-and-goals.md`, L2). Goal 7 builds payments on Stripe and the accounting sync for Desktop. The senior developer (6d) is still unknown.

## 2026-10-14 — Pricing plan finished: the remaining quote-lock, cost and margin questions answered

**Decision (Mason, in chat: "I want to finish the plan and goal"; each answer picked from recommended options).** The quote lock covers prices only. A price change must be re-sent before it is billed, with no admin bypass. Bookings stay locked until closed, and edits don't move the expiry date. A cost spike needs admin below-cost approval at Convert. The workbook flags moves over 10%, below-cost prices and margins under the product's own floor. Reps never see cost or margin. Margins are set per product. Supplier-cost rollout and Early Bird are parked. Field jobs from a never-sent planned quote stay as today.
**Why.** Customers are billed only prices they were sent, without freezing legitimate edits; cost stays with admins.
**What this forbids/implies:** once a quote is sent, every route from it to something billable takes prices from the sent version, enforced in the database. Details and the full answer list are in sections 4-5 of `docs/plans/2026-10-13-pricing-history-cost-tracking-and-quote-pricing-PLAN.md`. The plan is finished but not started.

## 2026-10-14 — Clarification: the 6e and 6g rules leave field-application billing as it is

**Decision (clarifies the two 2026-10-14 entries below, "Invoices made from scratch carry no product lines" and "Products are billed only when delivered").** The 6e rule covers invoices made from scratch, as it was explained to Mason: a `misc_charge` or `chemical_sale` invoice with no order or delivery behind it. The New Invoice page makes `misc_charge` invoices, and without `?type=misc_charge` it defaults to `chemical_sale` (`src/pages/InvoiceDetail.tsx`). It does not cover field-application invoices: direct field-app, blend-ticket and completed-job invoices. For the 6g rule, chemicals applied on a field application count as delivered goods.
**Why.** Field-application invoices have no order by design (`invoices_field_application_has_no_order`; `docs/workflows/QUOTE_TO_DELIVERY.md`, Field Application Workflow) and carry chemical lines. Read literally, the two entries below would refuse every one of them. Codex flagged this on PRs #911 and #918.
**What this forbids/implies:** Goal 3's enforcement must not refuse field-application, blend-ticket or job invoices (all stored as `invoices.invoice_type = 'field_application'`) for having product lines or no order, nor credit memos (return credits, created only by `issue_return_credit`, carry negative product lines by design). Job and blend-ticket invoices must be capped in PostgreSQL (not yet enforced; Goal 3) at the quantity applied on their job or blend ticket, summed across every active invoice for that source including split siblings, whenever they can still be edited (`draft` or `unposted`), including concurrent saves. A direct field-app invoice has no separate source record (the entry is the application record), so it is not capped: it can be corrected while still editable, and after posting it can be unposted while unpaid in an open period; otherwise it needs a field-invoice credit operation that does not exist yet and Goal 3 must build. The entries below stay as written.

## 2026-10-14 — Invoices made from scratch carry no product lines

**Decision (Mason, in chat: "confirm 6e", after a plain-English explanation of goals-plan question 6e).** An invoice made from scratch (no order, no delivery) carries **only service or misc charges**, never product lines. Product sales go through an order and a delivery; a counter sale uses a quick delivery, which records the delivery and the invoice together.
**Why.** A from-scratch invoice links to nothing, so neither the delivery-quantity cap nor the order/delivery overlap guard can see it. Product lines on one could overbill, double-bill a delivered sale, or bill goods with no matching stock or delivery record. It also follows from the same day's rule that products are billed only for delivered goods.
**What this forbids/implies:** this closes the owner decision in the `KNOWN_ISSUES.md` entry "an invoice made from scratch can name any product and quantity". Enforcing it on every create, edit, import and direct server path is Goal 3 work in `docs/plans/2026-10-13-direction-and-goals.md`; until then the gap stays open. Service and misc charges on from-scratch invoices stay allowed.

## 2026-10-14 — Chem Man's last bill is 2026-12-31; CRX-only billing pilot from 2027-01-01

**Decision (Mason, in chat, goals-plan questions 6f and 6k).** Chem Man issues its last new bill on **2026-12-31**. From **2027-01-01** all billing runs in CRX; the first 30 days are the pilot, reconciled daily. This replaces "retired for billing by spring 2027" in the 2026-10-13 direction entry below.
**Why.** Mason wants the new year to start in CRX.
**What this forbids/implies:** the plan is compressed. The build estimates (roughly 14–25 weeks) exceed the time left (about 11 weeks), so `docs/plans/2026-10-13-direction-and-goals.md` orders work by what must be ready on 2027-01-01, and Mason decides any scope cut when a checkpoint slips. Returns on Chem Man-billed deliveries stay allowed after 2026-12-31 (the 2026-10-07 rule). Detail: `docs/changelog.d/2026-10-14-goals-plan-sol-review-revision.md`.

## 2026-10-14 — Products are billed only when delivered; advance money is prepay

**Decision (Mason, in chat: "yes i agree with recomendation", question 6g).** Product lines are billed only for goods actually delivered. Money a customer pays in advance is recorded as prepay, not as an invoice for undelivered goods.
**Why.** Billing ahead of delivery leaves nothing to cap the quantities against and invites overbilling.
**What this forbids/implies:** whole-order invoices for undelivered goods are not a supported workflow. Goal 3 enforces the cap across all of an order's invoices. The 2026-10-14 orderless-invoice entry above follows from this.

## 2026-10-14 — Mason Wells owns compliance and inventory readiness; L1–L3 are his tasks

**Decision (Mason, in chat: "mason wells on both", question 6h; and "dont force these, we will do that dont need code for this").** Mason owns pesticide compliance and inventory readiness. The goals plan's compliance, physical-inventory and opening-balance checks (L1–L3) are his own business tasks.
**Why.** He will run the business readiness work himself.
**What this forbids/implies:** agents do not build anything for L1–L3, and do not gate or hold other work on them. They still report any code defect they find in those areas.

## 2026-10-14 — An outage may last overnight

**Decision (Mason, in chat: "overnight", question 6i).** CRX may be down overnight, but it must be back by the next business morning.
**Why.** That's the downtime the business can absorb.
**What this forbids/implies:** this is Goal 6's recovery-time target. The data-loss limit is separate: only what point-in-time recovery allows (minutes, not a day), because Mason is paying for point-in-time recovery.

## 2026-10-14 — Only admins change commission splits

**Decision (Mason, in chat: "admin only on commision splits", question 6j).** Only admins change commission splits, on customers, jobs, quotes and orders.
**Why.** Splits decide who gets paid.
**What this forbids/implies:** this tightens what shipped in PR #907, where a customer's assigned rep may still edit that customer's default split (`COMMISSION_SPLIT_ADMIN_OR_ASSIGNED_REP`). It also tightens jobs, where any active rep can edit the split today. Making splits admin-only is a Goal 2 follow-up code change, with the usual review and its own migration.

## 2026-10-14 — Pricing: revised quotes keep locked prices; reps see last-charged prices, price history stays admin-only; prices come in through the full Excel workbook

**Decision (Mason, in chat).** (1) A revised quote keeps its locked prices, with "update to today's prices" per line and for the whole quote, and a rewind to the last version quoted. (2) Reps see the last price charged to a customer; price history is admin-only ("only admin can see the price hisotry"). (3) Prices come in through the full downloadable/uploadable Excel workbook, with no automatic PDF reading for now ("we can build this in future"); inline edits stay for one-off fixes.
**Why.** Prices arrive as supplier PDFs, emails and texts, monthly and sometimes mid-month. Mason wants control, visibility and accountability ("scared a agent would extract numbers wrong"); a workbook can be checked by several agents before it is applied.
**What this forbids/implies:** not built. Never auto-apply prices read from a document; future PDF reading may only draft a workbook. Price history, sell and cost, stays admin-only (2026-07-20). Quotes and detail: `docs/plans/2026-10-13-pricing-history-cost-tracking-and-quote-pricing-PLAN.md`.

## 2026-10-13 — Billing: an order's bill can be split to a landlord

**Decision (Mason, in chat: "landlord yes").** Splitting an order's bill to a landlord, a customer other than the order's own, must work.
**Why.** The 2026-10-13 branch salvage review found it never can today: the live trigger `trg_guard_invoice_terminal_order` refuses any invoice whose customer is not its order's customer (`INVOICE_ORDER_CUSTOMER_LINEAGE_INVALID`; read from the live function, not exercised).
**What this forbids/implies:** not built. The fix must let a split bill a landlord without opening the general customer-lineage check. Tracked in `TODO.md`; the branch cleanup change (PR #901) adds the full `KNOWN_ISSUES.md` entry.

## 2026-10-13 — Pricing: a sent quote's prices stay locked until it is accepted or expires

**Decision (Mason, in chat: "yes a sent quote should stay locked until accepted or expires").** Once a quote is sent, its line sell prices stop following the catalog until it is accepted (becoming an order at those prices) or it expires.
**Why.** Each line's cost is frozen at save (`quote_items.cost_at_quote_cents`), but its sell price is not. Two 2026-10-13 reviews of `save_quote`'s live body (not exercised) found that every save, including Convert to Order, re-prices lines without a manual override to that day's tier price.
**What this forbids/implies:** not built; until it is, nothing may describe sent-quote prices as locked. Revised quotes keep their locked prices (2026-10-14 entry above). The open design questions (when the lock starts, how a restored version keeps its prices, expiry, overrides) are in `docs/plans/2026-10-13-pricing-history-cost-tracking-and-quote-pricing-PLAN.md`, to be iterated before any build.

## 2026-10-13 — A plain "I approve" is enough; no code to type

**Decision (Mason, in chat: "can we make it even simpler than that? … I just want to say I approve and that's good enough").** For a parked migration, Mason's whole-message reply `I approve` (also `approve`, `approved`, `yes I approve`) is his approval; he no longer types the 6-digit code, which is now shown only as a reference number. `approve <code>` still works.
**Why.** He wants fewer hoops. The code's one real job was to tie his reply to a specific request, so an "I approve" meant for a plan or a merge could not approve a database change still waiting from earlier. That job moved to the reply hook: a plain `I approve` counts only when the agent's message just before it was that request's summary, exactly as printed and nothing else, and with nothing waiting it is ordinary chat.
**What this forbids/implies:** agents explain the change first, then send the summary alone as its own message; if they say anything else first, they show it again. A bare "yes" or "go" is still not this approval. Everything else in the 2026-10-09 entry below stands, including the accepted residual (an agent that deliberately fakes the approval is not stopped). Detail: `docs/changelog.d/2026-10-13-owner-approval-plain-reply.md`.

## 2026-10-13 — Sales reps work with ANY customer; rep scoping is dropped

**Decision (Mason, in chat, 2026-10-13).** First "reps should be able to make invoices or email customers that arnt theirs" (session "App scalability assessment"), then, in the session that built the change: reps "can see all and edit all" customers; "Everything customer-related" opens (addresses, contacts, documents, facts, interactions and their transcripts, external identities); statements and year-end summaries open; reps invoice under their **own name only** (admins may name anyone); **only an admin** changes which rep a customer is assigned to; and on a customer not assigned to them a rep cannot change its **default commission split** (admin or the customer's own rep only).
**Why.** Reps sell and bill across the whole customer base: 146 of 154 live customers have no assigned rep, so the old "assigned customers only" rule blocked almost all rep invoicing and emailing.
**What this supersedes:** the 2026-10-06 entry below ("reps bill only their own customers"), and the 2026-10-09 admin-only invoicing plan (PR #902, closed unmerged; its `20261013160000` was never applied). Rep scoping is formally dropped.
**What this forbids/implies:** `20261013220000_reps_work_any_customer.sql` removes every assigned-rep access test on the invoice, customer and customer-record paths and adds `customers_guard_rep_edit_20261013`; the `customer-document-files` Edge Function opens documents the same way. Still narrower: `SALESMAN_SCOPE_DENIED` (own name), `INVOICE_SCOPE_DENIED` / `SPLIT_SET_NOT_OWNED` (a rep changes or posts only an existing invoice under their own name: they are its salesperson, or it has none and they created it; the agent's reading of "own name", added after review, so it also covers other people's drafts), `REP_CANNOT_REASSIGN`, `REP_MUST_SELF_ASSIGN` (a rep's new customer is theirs), `COMMISSION_SPLIT_ADMIN_OR_ASSIGNED_REP`, and two money safeguards the wider edit access needed: a rep cannot deactivate a customer with posted or overdue invoices (`CUSTOMER_HAS_OPEN_INVOICES`) or edit a prepay balance directly (`PREPAY_BALANCE_SERVER_ONLY`). "Statements" means the 90-day ledger on a customer's page; printable and emailed statements (AR Aging) stay admin-only. **Also decided 2026-10-13 (Mason, "Reps see all invoices"; he kept the three safeguards above):** reps READ every invoice, read-only for other reps' invoices. That ships as the next change, because the wider read needs the own-name check on every other invoice function first (list in `KNOWN_ISSUES.md`). Every action that is already admin-only stays admin-only, and the other invoice actions reps can already call (unpost, payments, prepay and credit-memo application) keep today's gates until the next change; a rep still reads only the invoices they created or are the salesperson on. The order-invoice RPCs' salesperson check (a rep naming another salesperson) is the follow-up change. Commissions are unaffected (they come from orders and jobs, not from who typed the invoice). Never propose admin-only or own-customer-only invoicing again. Also recorded as Goal 2 of `docs/plans/2026-10-13-direction-and-goals.md`; this entry replaces the short one PR #904 added. Source: `docs/changelog.d/2026-10-13-reps-work-any-customer.md`.

## 2026-10-13 — Direction: build, clean up, senior-developer handoff, then roll out

**Decision (Mason, in chat, answering the scalability review).** Finish Goals 1–7 of `docs/plans/2026-10-13-direction-and-goals.md` (including a QuickBooks Desktop sync and online card/ACH payments), clean up, hand off to an outside senior developer for independent review, then roll out, with Chem Man retired for billing by spring 2027.
**Why.** The review found a sound foundation but real gaps, and an outside expert should check the system before real money depends on it.
**What this forbids/implies:** the same day Mason also chose a Supabase Pro upgrade with point-in-time recovery, private photos, and keeping all AI tooling (documented) at handoff. The goals doc sets priorities only and authorizes no build; open questions are listed there.

## 2026-09-20 (recorded 2026-10-14) — The parked return-credit gate work is closed, not resumed

**Supersedes** the "What this forbids/implies" rule of the 2026-09-01 entry "split the return-credit
landing: docs now, migration-gate hardening separately", which said not to treat the parked gate work as
abandoned.
**Decision.** Mason closed that work's PR #544 without merging it on 2026-09-20. Its measured findings
moved to open issue #747 the same day.
**Why.** The PR's stated purpose had already landed on `main` separately, its technical premise was
superseded, and two independent reviews agreed it should be neither merged nor repaired in place (the
PR's closing comment).
**What this forbids/implies:** do not resume or reopen PR #544. The branch the 2026-09-01 entry names is
kept only as issue #747's evidence. Work on the migration-proof gate starts from issue #747.

## 2026-08-27 (recovered 2026-10-13) — Product data model: the ingredient identity model (D-AA)

**Recovered** from never-merged PR #507 (`claude/product-plan-rev12-followup`); this change merges its
Revision 13 into `docs/plans/2026-08-19-product-data-model-BUILD-PLAN.md`, whose §D-AA is authoritative.
**Decision (Mason, in chat, 2026-08-27):** D-AA-1, a CAS number, where present, is the chemical's identity
across every name and spelling, so a CAS match merges automatically. D-AA-2, any identity claim resting
on a name alone waits for Mason's side-by-side approval; CAS-less identities are provisional and listed
for CAS backfill. D-AA-3, a match by name OR CAS that claims a different canonical parent is refused at
import with a named error, before any write. D-AA-4 (settled technically): no path renames a shared
ingredient row, and multi-identity inserts take a deterministic order.
**Why.** A CAS number is an official registry identifier, while names are not unique and change, so a
name-only match is a suspicion that goes to a person; and ambiguous chemistry must not enter the system
(plan §D-AA).
**What this forbids/implies:** WP-1 implements D-AA as settled; Revision 12's `ON CONFLICT … DO UPDATE SET
name` mechanism stays withdrawn. Until WP-1 ships, concurrent creation of one new ingredient can still
duplicate rows (an open HIGH in the plan).

## 2026-08-09 (recovered 2026-10-13) — Pricing: commission clawed back on returns, no historical backfill, per-product margin targets, below-cost as a hard rule

**Recovered** from never-merged PRs #350 (`claude/pricing-audit-strategy-jym8rr`) and #397
(`codex/pr389-coderabbit-fixes`). Source: `docs/audits/2026-08-08-product-pricing-full-audit-and-strategy.md` (removed 2026-10-28; listed in `docs/audits/2026-10-28-removed-finished-docs.md`).
**Decision (Mason, in chat, 2026-08-09):** (1) a return claws back commission proportionally: unpaid
commission is reduced, and paid commission becomes a debit against the rep's next check. **Not built as
of 2026-10-13** (trace in `KNOWN_ISSUES.md`). (2) No backfill of return costs: credit memos issued before
the live apply of `20260827041100_rebuild_return_credit_cogs_reversal` (ledger `20260901182753`) are out
of scope; revisit only if real customer returns predate it. (3) Margin targets are per product; a global
value is only a fallback (seeding is in `TODO.md`). (4) Below-cost lines are refused server-side unless an
approval reason is checked against the locked cost, with an admin exception; live since 2026-08-12
(`20260812115237_enforce_below_cost_admin_approval`) on every money-write RPC.
**Why.** The 2026-08-08 audit found the sale-time margin guard was only a text colour, so a rep could save
a below-cost line freely; and the existing return-cost rows were test and transitional data, not real
history. The sources record no separate reason for the clawback or the per-product targets.
**What this forbids/implies:** browser below-cost checks are a convenience, never the control; a new
line-writing path must join the server-side wall, and an unrecognized below-cost path fails closed.

## 2026-10-09 — Mason approves parked migrations by chat reply, not Windows Hello

**Decision (Mason, in chat: "I want to remove the windows hello thing. I do a lot of work from phone … I want less", then "go - i accept the trade off").** A migration that deletes data, overwrites existing rows or changes who can access what still waits for Mason, but he approves it by replying `approve <code>` as a whole message in the conversation that asked him (which he can reach from his phone), instead of a Windows Hello PIN or fingerprint at the PC. This supersedes rule 1 of the 2026-09-29 entry below; its other rules (checked last, apply-script door only, one install, 30 minutes) stand.
**Why.** He works mostly from his phone, so the PC-only step blocked these changes. The trade-off put to him and accepted: a whole-message reply recorded by a UserPromptSubmit hook stops a parked migration being applied by mistake, on a misread handoff, or on a relayed "Mason said yes", but unlike Windows Hello it does not stop an agent that deliberately fakes the approval, by writing the approval file or by running the reply hook by hand with a made-up message (agents run on his PC with his permissions).
**What this forbids/implies:** agents never send, relay or paraphrase the reply on his behalf, in any session; only his own message counts, and only in the conversation that built the request and will apply it (the hook looks nowhere else). The 2026-10-01 self-verifier residual below now also covers the reply hook. Detail: `docs/changelog.d/2026-10-09-owner-approval-by-chat-reply.md`.

## 2026-10-07 — Documentation-only pull requests merge without the final Sol review

**Decision (Mason, "i appve 870", 2026-10-07).** He approved PR #870's proposal (`docs/plans/2026-10-02-sol-skip-for-low-risk-changes.md`). A pull request whose every changed file is documentation, as listed in `docs/reference/sol-exempt-paths.md`, may merge into `main` without the exact-SHA Sol proof. CodeRabbit must still have APPROVED the exact head, every required check must be green, and the head must be pinned and contain its base. Code, migrations, package files, the agent safety layer (`.claude/`, `.codex/`, `.agents/`, `.husky/`, `.github/`, `.coderabbit.yaml`) and the rule-defining documents still need Sol.
**Why.** Sol runs only where the Codex CLI is installed, so plain documentation changes stalled at the last step after every other gate had passed. CodeRabbit remains an independent reviewer of every such change.
**How it was adopted.** An agent may not weaken a review gate, so an agent built and fully reviewed the change, including a Sol review (it touches `.claude/`, so it is not eligible for its own exemption). The rule takes effect only through **Mason's own hand-merge** of that pull request, as with #796; no agent merges it. The guard implementation is stricter than the proposal in four ways: only `.md` files qualify; `claude-model-tuning.md`, `sol-exempt-paths.md`, `migration-history.md`, `AGENT_ONBOARDING.md`, `gotchas.md`, `coding-guidelines.md` and the three commands' canonical `docs/audits/*-prompt.md` files stay Sol-required (the onboarding and gotchas pages added on Sol's suggestion, Mason: "add those two", 2026-10-09; the coding guidelines, which share the gotchas page's "Any code change" route, on the Codex review's, 2026-10-10); a nested `CLAUDE.md`/`AGENTS.md`/`GEMINI.md`/`AGENT.md` or package file anywhere needs Sol; and the never-eligible lists are matched without regard to case, while the eligible folders must match exactly. **Mason later narrowed it ("Drop the reference", 2026-10-10):** `docs/reference/` is no longer eligible, because most of its pages are rules agents follow before changing code and review after review found one more, so every reference-page change gets Sol.
**What this forbids/implies:** the lists live in `.claude/hooks/sol-exempt-lib.mjs` (its readable copy is `docs/reference/sol-exempt-paths.md`). A new folder needs Sol until it is added there on purpose, and that change itself needs Sol. Any uncertainty in reading the diff means Sol is required. Source: `docs/changelog.d/2026-10-07-sol-exempt-docs-only.md`.

## 2026-10-06 — CRX-LIFE-001 lands as scoped; rep scoping of the order-invoice RPCs is the next change

**Superseded 2026-10-13** by "Sales reps work with ANY customer" above: the customer-scope half is dropped (reps may bill any customer); the salesperson half (reps bill only under their own name) still stands and is the next change. Kept below as history.

**Decision (Mason, in chat: "Land it then lock down rep scoping next").** PR #885 lands the CRX-LIFE-001 fix (order invoices may only be `chemical_sale` or `misc_charge`; a `field_application` invoice can never carry an order) without widening it. Codex Luna round 3 rated two pre-existing gaps in the same RPCs HIGH: they check neither that the order's customer is assigned to the calling rep nor that the salesperson the caller names is themselves. Those are deferred by this decision, not by an agent, and are the next job.
**Why.** Closing them touches delivery completion and split billing (`complete_delivery` calls the split RPC), so it needs its own reviewed change; the CRX-LIFE-001 fix stands on its own and is proven.
**What this implies:** the rep-scoping change is the immediate follow-up — reps bill only their own customers and only under their own name, admins unrestricted, matching `save_invoice`'s `CUSTOMER_SCOPE_DENIED`. The gaps stay listed as OPEN in `KNOWN_ISSUES.md` until it lands. Source: `docs/changelog.d/2026-10-06-crx-life-001-*.md`.

## 2026-10-03 — Claude plans, then proceeds; agents never ask Mason to act for CodeRabbit

**Decision (Mason, in chat).** Claude drops its "post a plan and wait for Mason's OK" pause and works like Codex: post a short plain-English plan, then continue. Agents request any CodeRabbit review themselves and never ask Mason to comment, label, or click for it (FarmRx adopted the same rule in its own repository).
**Why.** Mason wants maximum agent autonomy and no manual CodeRabbit step; he can still say "stop" at any time after seeing the plan.
**What this forbids/implies:** the approval gates in `AGENTS.md` › Safety and Protected Delivery are unchanged, and each still needs his explicit yes in the current conversation. Source: `docs/changelog.d/2026-10-03-slim-agent-guidance.md`.

## 2026-10-02 — guards block only what cannot be undone; everything else warns. Lighter review for UI and wording changes

**Decision (Mason, in chat):** Guards hard-block only irreversible or outward-facing actions: force pushes, wiping files or the database, secrets, live database changes and unreviewed migration applies, merging without the required reviews, forged review proofs, and Mason's own "stop". Every other guard warns instead of blocking or is removed. No new guard, hook or gate is built for 30 days unless something actually breaks for a customer. Separately, Mason said YES to lighter review: screen and wording changes ship on green checks plus CodeRabbit approval, while money, inventory, database and security changes keep the full Codex review (Luna rounds plus the exact-SHA Sol proof). The lighter-review rule is not implemented yet; it needs its own change to the merge gate and `.claude/commands/ship.md`.

**Why:** In the 14 days to 2026-10-02 the guards recorded 915 blocks, about two-thirds from three sources that protect nothing irreversible (review-proof-guard's shell allowlist 359, the two "prove it" Stop hooks 280, a cosmetic PostToolUse migration block 109). Each false positive tended to spawn a guard-fix PR, which ran the full review chain and added more guard code: the hook stack grew from about 16k to 39k lines after the 2026-09-10 "fewer guards, more product" request. Only about 2 of the 23 merges after 2026-09-20 were product work.

**Operative rule:** When a guard blocks a harmless command, work around it and note it; do not open a PR to tighten or patch that guard. A reviewer finding that a speed-bump guard can be bypassed is not a blocker unless the bypass reaches something irreversible. Branch protection, CI and CodeRabbit are the boundary for guard files. Detail: `docs/changelog.d/2026-10-02-guard-cleanup-noisy-blocks.md`.

## 2026-10-02 — CORRECTION: PRs do merge on CodeRabbit's approval under `protect-main`

**This amends the 2026-09-26 "Fewer permission prompts" entry below**, which said "no PR has yet merged on such an approval." PRs had in fact been merging on that approval since 2026-09-28.
**What is true.** All 13 PRs merged between the ruleset's last update (2026-09-27 13:05Z) and #841's merge (2026-10-02 17:39Z), #830 first and #841 last, merged with CodeRabbit's APPROVED review on their exact merged heads, checked 2026-10-02 from each PR's reviews. The full list is in `docs/changelog.d/2026-10-02-coderabbit-approval-merges-recorded.md`. A push after an approval still dismisses it, as that entry says.
**What this forbids/implies:** no rule changes. Read that entry's approval observation through this correction.

## 2026-10-01 — Mason accepts the owner-approval "self-verifier" residual and hand-merges PR #857

**Source:** Mason, "I'll merge 857" (2026-10-01); he merged #857 himself (`653addd6b`). Detail in `docs/changelog.d/2026-10-01-owner-approval-hand-merge-and-install-preflight.md`.
**Decision.** Sol's second #857 finding (the approval verifier is code in the same checkout, so a local edit could disable it) is the 2026-09-29 residual. Mason accepted it for the #857 merge only; it remains a known, open weakness of the route, and reviewers stay free to raise it and anything else.
**Why.** On one PC any process running as Mason can edit any local check and read the Supabase token directly, so this cannot be closed locally. What stands in the way is policy: agents must not edit guard files or call the database API outside the gated doors. Hooks and permission prompts only narrow the supported agent tool paths (native edits to guard files ask Mason; they are not denied), and a same-user process outside those paths is not stopped.
**Closing it** needs parked-migration applies in a GitHub Actions workflow on protected `main` (token as a repository secret): a separate project that needs Mason's go.

## 2026-09-29 — Mason approves parked migrations with Windows Hello, never with a chat yes or a GitHub action

**Superseded in part 2026-10-09:** the approval is now his `approve <code>` chat reply, not Windows Hello (see the 2026-10-09 entry above). The rest of this entry is kept as history.

**Source:** Mason, in the field-season delivery session on 2026-09-29. He was shown a plain-English
design, then chose between covering only access-changing migrations and covering all three parked
kinds. He replied **"approved all three"**.

**Problem.** The apply gate parks three kinds of migration for Mason: one that deletes data, one
that overwrites existing rows, and one that changes who can access what. Nothing could apply them.
Agents have no override (Sol HIGH, 2026-09-26: a flag an agent passes itself proves nothing). The
only route left to Mason was pasting SQL into the Supabase Dashboard, which
`DATABASE_CHANGE_CHECKLIST.md` forbids. That blocked the field-season install `20260914101000`.
A GitHub approval, label or comment cannot fill the gap, because agents act through Mason's own
GitHub token.

**Decision.**
1. A parked migration applies only with Mason's **Windows Hello signature** of that exact migration.
   The key lives in his PC's security chip, and Windows releases each signature only after his
   PIN or fingerprint.
2. What he signs is built by `.claude/hooks/owner-approval-lib.mjs` from the file itself:
   - the migration name and the sha256 of its SQL;
   - the pull request number and its exact head;
   - what the safety check flagged;
   - a 30-minute window and a one-time nonce;
   - the plain-English summary he is shown.
   The verifier recomputes that summary and the safety check's findings from the signed fields and
   the file, so the genuine approval window cannot understate what the approval covers.
3. The signature is checked **last**, after the reviewer proofs, the Sol proof and the pull-request
   landing gate, against the PR and head that gate confirmed. An approval never skips another check.
4. The approval is honoured only by `scripts/apply-migration-file.mjs`, never by the MCP
   `apply_migration` tool, and it is used up before transmitting. It is refused once the migration
   is in the live ledger.
5. The public key pinned in `.claude/hooks/owner-approval-key.json` must equal the key Windows
   Hello holds on the PC at that moment. So a software key an agent generated and committed does
   not work.
6. Commands:
   - `node scripts/owner-approval-setup.mjs`: one time, Mason at the PC, with a self-test signature.
   - `node scripts/owner-approve-migration.mjs supabase/migrations/<file>.sql`: per migration,
     only once every other proof is fresh.

**Supersedes:**
- the 2026-09-26 autonomous-landing wording "parked and Mason applies it himself";
- the 2026-08-01 Factory rule "Do not add Windows Hello, a PIN…", which governed the Software
  Factory's owner touchpoints; the Factory was removed on 2026-08-07.

**Residuals (honest):**
- This is as strong as the rule that agents cannot edit the guard files, the same boundary every
  other gate relies on. It adds no new way around that boundary, and it does not remove the existing
  one.
- Windows Hello's own prompt does not show what is being signed (Luna BLOCKER, round 2). Any
  program running as Mason could draw a look-alike approval window, then trigger the real prompt
  for a different parked migration.
  - So the signature proves that Mason was physically present and consented. It does not prove
    that he read the true summary.
  - What bounds it: an approval unlocks only a migration committed in an open PR whose exact head
    CodeRabbit APPROVED and Sol cleared, with both reviewer proofs fresh. A deceived approval can
    therefore unlock only a change two independent reviewers already passed.
  - Mason's practice: approve only right after an agent asked for it in chat, and only when the
    migration name in the window matches that request.

**Operative rule:** a parked migration needs BOTH:
- Mason's explicit yes in the current conversation, per AGENTS.md (Codex P1, PR #845): agents still
  ask first;
- his valid Windows Hello signature, which is the part the gate can verify.

A GitHub approve, label or comment, and any file an agent writes, are neither. Never
paste migration SQL into the Supabase Dashboard.

## 2026-09-29 — nested-command guards: stop parser fixes after four review rounds and land PR #795

**Source:** Mason, "accept and land" (2026-09-29 and 2026-09-30); detail in `docs/changelog.d/2026-09-29-pr795-stopped-after-luna-round4.md`.
**Decision.** Parser fixes stop; remaining findings are recorded known gaps (`docs/reference/agent-guardrails.md`,
"Accepted residuals") and the work lands. One that beats GitHub's `main` protection, or a serious Sol finding, goes to Mason.
**Why.** Each round found new holes, and the protect-main ruleset (no bypass actors) still requires review and green checks.

## 2026-09-28 — nested-command guards: fix the bugs, accept what no command reader can close

**Source:** Mason, "fix and accept" (2026-09-28); detail in `docs/changelog.d/2026-09-28-nested-guard-luna-round1-fixes.md`.
**Decision.** Guard logic bugs are fixed; script files, run-time program names outside `$`/backtick syntax, and the
Codex guard not re-checking decoded payloads are accepted residuals. The push-parser timeout is tracked separately.
**Why.** Parsing cannot see a script's contents or a name assembled at run time.

## 2026-09-26 — Fewer permission prompts; CodeRabbit reviews every PR automatically; GitHub requires its approval again

**Source:** Mason, 2026-09-26 ("give permissions more freely to both codex and claude … i want [CodeRabbit] used alot more often"; plan "yes", "A" twice), "Post" (2026-09-27) and "No prompt" (2026-09-28); PR #841, replacing #822. Evidence, item-by-item detail and residuals: `docs/reference/agent-guardrails.md`, "Fewer prompts, automatic CodeRabbit, fail-closed merge guard".
**Decision.** (1) Claude's `ask` tier keeps only what Mason can judge plus every production-gate file (`scripts/check-agent-guidance.mjs` derives that set and fails CI on a gap); `gh pr merge` moves to `allow`. (2) CodeRabbit reviews every non-draft PR on every push; for a skipped head an agent posts `@coderabbitai review` once (reverses the 2026-09-07 "never post" rule; supersedes "automatic reviews disabled" in the 2026-08-28, 2026-08-30 and autonomous-landing entries). (3) `protect-main` requires one approval of the latest push, stale approvals dismissed, no bypass actors, so admins are bound too (supersedes the 2026-09-02 removal); only CodeRabbit can give it and only Mason changes the ruleset. Observed once: CodeRabbit APPROVED #841's head `18cf44114` (2026-09-30) and GitHub briefly read `APPROVED`; the next push dismissed it, as the rule requires, so no PR has yet merged on such an approval. The local merge guard separately requires that approval on the exact head. (4) Codex hooks were re-trusted; re-check trust after any `.codex/hooks.json` change. (5) The merge guard runs under a fail-closed launcher: a crash, timeout, non-verdict output or unreadable call denies anything that could merge.
**Why.** 186 of Mason's 209 prompts in two weeks were routine guard edits, all approved; CodeRabbit capacity grew; a GitHub-enforced approval keeps an unreviewed PR out even if a local gate weakens. Cost accepted: if CodeRabbit is down, nothing merges.

## 2026-09-26 — autonomous landing: agents merge and apply non-destructive migrations on their own once the final reviews are clean

**Source:** Mason, in the autonomous-landing build session on 2026-09-26. He first chose this in
another session ("yes to both"); a relayed decision is not authorization, so the rule was restated to
him in plain English in this session — including that every change, even a small wording fix, would
now need a Sol review and so use more Codex credits — and he replied, in his words: **"Yes I
approve."** He did not pick a different channel for the daily summary, so it goes to a GitHub issue
comment that emails him.

**Decision.**
1. Every change gets a final exact-SHA `gpt-6-sol` (high) Codex review and a CodeRabbit review of the
   final head. When both are clean — CodeRabbit APPROVED that exact head, no unresolved objection —
   and every required check is green, the agent **merges by itself**. No per-merge ask.
2. Under the same conditions, that change's **non-destructive migration is applied live by the
   agent**, in any session, armed or not. The proof gate is unchanged and now required everywhere:
   the `rls-security-reviewer` + `migration-drift-reviewer` proof and a fresh content-bound Sol proof,
   minted by `scripts/write-apply-proofs.mjs`, each under 30 minutes.
3. **Still Mason's, always:** destructive migrations (DELETE/TRUNCATE of business rows, DROP of
   data-bearing tables or columns — `destructiveMigrationCheck`), migrations that overwrite
   existing rows (item 6), Edge Function deploys, and
   secrets, authentication, billing and permissions changes.
4. Mason gets a short plain-English daily summary of what merged, what was applied, and what is
   waiting on him (`.github/workflows/daily-landing-summary.yml`).
5. **Where "permissions" starts (added the same day).** Sol's round-9 review showed that item 3 was
   not enforced for migrations: 48 of the last 60 carry GRANT/REVOKE lines, almost all routine. Asked
   in plain English, Mason chose **"Routine auto, widening waits"**: agents apply the routine
   lock-down lines for brand-new tables and functions themselves; anything that opens access wider
   (e.g. to the public), removes or edits an existing access rule, turns off row security, or touches
   logins/roles waits for him. Enforced by `.claude/hooks/migration-access-lib.mjs`
   (`accessChangeCheck`), which the apply guard runs right after the destructive check. Measured on
   the last 60 real migrations: 38 would apply by themselves, 22 wait for him (10 destructive, the
   rest access changes to existing objects or the storage schema). A function or view the migration
   REPLACES is not treated as new (Sol round 10): its access just before the migration is rebuilt
   from the earlier migration files — Supabase's live default grants, then every GRANT/REVOKE, DROP
   and rename in order — and the migration waits for Mason if any role ends it with access it did
   not have before, including a DROP + CREATE that silently hands a locked function Supabase's
   defaults again. Where the history cannot say (dynamic SQL, look-alike overloads, a rename, no
   history at all as in the daily summary), it waits for him. Re-measured with this model: still
   38 routine and 22 his; a real locked-down helper replaced and granted to `authenticated` waits.
   Known limit: the `metabase_ro` reporting role's default read was set outside the migrations,
   so an object older than that default is assumed to have it.
6. **Overwriting data waits too (2026-09-27).** Sol's round-11 review found that a migration could
   overwrite existing rows (e.g. `UPDATE invoices SET total_amount_cents = 0`) and apply by itself,
   because item 3 only named deleting, and that a SECURITY DEFINER function could be rewritten to
   read the login table without any grant changing. Shown the measured cost of each option, Mason
   chose **"Data rewrites wait"**: a migration that overwrites existing rows — an apply-time
   UPDATE, INSERT ... ON CONFLICT DO UPDATE, MERGE or column type conversion on a table it did not
   create, or a function it runs while applying (followed through the functions that one calls)
   that changes rows — waits for him, like one that deletes them (`dataRewriteCheck`); and a
   SECURITY DEFINER body that reaches the `auth`, `storage` or `vault` schemas (other than
   `auth.uid()`-style identity calls) waits for him (`accessChangeCheck`). Adding rows or columns
   stays routine. Measured on the last 60 real migrations: 35 apply by themselves, 25 wait for him
   (10 destructive, 4 data rewrites, 11 access). He did not choose the stricter option of making
   every rewrite of a privileged function wait (only about 8 of 60 would then apply by themselves);
   other logic changes inside functions stay with the two reviewers and the Sol apply proof.

**What this supersedes.** The parts of the **2026-06-16 standing push policy** that limited
unattended landing, the **2026-07-13 hands-free migration policy** (its proof gate now applies in
every session, and the in-chat OK for a non-destructive migration is gone; its destructive refusal
stands and now also binds unarmed sessions), the **2026-07-17 CodeRabbit policy** and the
**2026-09-02 required-review removal** where they made a merge possible without CodeRabbit's
approval of the exact head, or required a replacement PR for every fix round, and the
**2026-09-20** entry where it confined the Sol gate to risky diffs. CI stays required; CHANGES_REQUESTED
still blocks; `--admin` and `--auto` merges stay refused.

**Operative rule (how it is enforced).**
- `pr-merge-guard.mjs` and the Codex `production-action-guard.mjs` deny a merge into `main` unless
  CodeRabbit's latest verdict is APPROVED on the exact `headRefOid`, the newest run of every reported
  check is green with `mergeStateStatus` CLEAN, the head already contains GitHub's real base (the
  compare API reports `behind_by` 0 — Sol HIGH, round 7), and a fresh Sol proof is bound to that head
  and base. The migration landing gate applies the same containment check. `--auto` into `main` is refused outright, and every agent merge must carry
  `--match-head-commit <the head the gate checked>` so GitHub itself refuses a head that moved between
  the check and the merge (REST and connector merge routes cannot carry it and are refused).
- `migration-apply-lib.mjs` applies the formerly hands-free-only proof set in every session and refuses
  destructive SQL for agents everywhere, with NO override: an approval flag the agent passes itself
  cannot prove Mason approved that exact migration (Sol HIGH, round 6), so a destructive migration is
  parked and Mason applies it himself. A Mason-bound approval mechanism is a possible follow-up.
- Autonomous applies come from Claude sessions only. Codex's `production-action-guard` blocks every
  live apply, and its old protected-environment migration workflow no longer exists, so a Codex
  session hands its migration to a Claude session (Sol MEDIUM, round 6).
- Armed autopilot lets exactly two whole-command shapes through to those guards — a plain
  `git push origin <work-branch>` and `gh pr merge <n> [--squash|…] --match-head-commit <sha>` — and
  still denies every other push or merge spelling.
- The landing gate runs inside the hook's time budget and refuses before a slow GitHub could let the
  15-second hook be killed (a killed hook allows).
- The CodeRabbit lifecycle workflow waits out running checks instead of failing, no longer restarts CI
  with a PR-description summary, releases its provider label once a review lands, and lets a fix on the
  SAME PR earn one follow-up review (candidate epochs). See `docs/reference/coderabbit-native-review.md`.

- The apply is bound to its pull request (`migration-landing-gate-lib.mjs`, added after the exact-SHA
  Sol review of the introducing PR raised it HIGH): it must run from a clean checkout of the PR's
  branch with the migration committed at HEAD, HEAD must be the open PR's head into `main`, and that
  head must carry CodeRabbit's APPROVED verdict, green checks and a fresh exact-SHA Sol merge proof —
  the same predicates the merge gates use. So a migration can no longer reach production before its
  PR's final reviews.

**Known residuals, stated plainly.** (a) The merge and apply proofs are self-attestable files on disk
(the documented `KNOWN_ISSUES` §4b residual); the gates make skipping a review an explicit act, not an
impossible one. (b) The daily summary reports
applies as the agents recorded them in `docs/changelog.d/`; it holds no database credential, and
adding one is a secrets decision that stays Mason's. (c) The plumbing PR that introduced this changed
the merge gate and lifecycle workflow themselves, so it cannot pass its own new rules: Mason merges it
by hand, once. (d) ~~`.claude/settings.json` still lists `Bash(gh pr merge:*)` in its `ask` tier,
which `defaultMode: "dontAsk"` turns into a silent denial.~~ **Closed 2026-09-27:** after #804 merged,
Mason approved in chat ("Yes do the settings PR") removing that one `ask` entry, and he merges that
PR by hand. `pr-merge-guard.mjs` is now the only thing deciding a `gh pr merge`. The GitHub-MCP
`merge_pull_request` tool is unchanged and stays in `ask`; agents merge with `gh pr merge`.

## 2026-09-25 — GPT-6 guidance: one priority order, Astra reviews plans, model IDs live in one reference

**Source:** Mason's answers in the 2026-09-25 guidance-review session (PR #797): he approved the
guidance and hook-text fixes ("Phases 1 + 2") and the roles "Luna reviews, Sol gate", with Astra
reviewing plans.

**Decision.** The model routing is the 2026-09-23 entry below, unchanged: `gpt-6-luna` builds standard
units, hunts, and iterates reviews; `gpt-6-sol` builds money and database units and, at `high`, is the
once-at-the-end gate for risky diffs. This entry adds
`gpt-6-astra` for plan, spec, and architecture review — run by hand, advisory, never a gate. Exact
IDs and efforts for every Codex role live in `docs/reference/codex-model-tuning.md`; `AGENTS.md`
names the roles only, so a future model change edits one reference document. (The session first
proposed `gpt-6-sol` at `medium` as the default builder; #796 landed first with Luna as builder,
Mason merged it, and that stands.)

**What this forbids/implies.** `AGENTS.md` now sets the order to follow when sources disagree: the
Hard Rules and every "never", which no request overrides; then the approval gates; then Mason's
current message, which sets scope and limits but never loosens either; then the rest of `AGENTS.md`,
the selected workflow, routed references, and history. It also holds one stop rule, under which a
workflow's round cap remains a ceiling. Hook reminders point at `AGENTS.md` for the hard-gate list
rather than restating a shorter one. Claude agents and workflows pin model aliases (`opus`), not
dated IDs.

## 2026-09-23 — retire the `gpt-5.6` class: `gpt-6-luna` builds and reviews, `gpt-6-sol` is the money gate

**Source:** Mason's decision on 2026-09-23, when the GPT-6 Codex class shipped: "use GPT-6 Luna for
all reviews and GPT-6 Sol for money and finance final gate reviews — make sure not routing to the old
models," then "we don't need Terra as builder" and "make Luna the builder as well."

**Operative rule.** Only two GPT-6 tiers are usable on this account and CLI — `gpt-6-terra` and
`gpt-6-spark` are refused here (reproduced 2026-09-23 and 2026-09-25 on both binaries; the refusal
matches a made-up name's, so it shows "not usable here", not "does not exist") [Update 2026-09-26:
the original wording said the two tiers "do not exist"; narrowed to the tested result] — so the old frontier/workhorse/light split collapses onto **Luna for volume (building, every
iterating review round, bug hunting) and Sol for money** (the once-at-the-end gate that mints the
proof). The 2026-09-20 tier decision below is unchanged in shape; only the model names moved.

**This moved guard code**, unlike the 2026-09-20 decision. The proof identity is an exact string, so
`REQUIRED_CODEX_MODEL`, `proofValid`, `CODEX_REVIEW_MODEL`, the `.codex/` mirror and every fixture
changed together. **Pre-existing `gpt-5.6-sol` proofs are void** — work holding one needs a fresh Sol
pass. Free to do then: Codex credits were exhausted until 2026-09-26, so nothing could move anyway.

**Do not re-derive the model names from an error message.** On `codex-cli` 0.153.4 every `gpt-6-*`
name was refused as "not supported when using Codex with a ChatGPT account" — **the same message a
made-up name returns**, so it proves nothing about spelling or plan access. Upgrading to 0.156.1 was
the fix. [Update 2026-09-26: not proven — the changelog downgrades this to an unverified hypothesis.
The wrappers resolve the Desktop app binary (then `0.155.0-alpha.16.3`), not the npm CLI that was
upgraded; the sample is one, and 0.153.4 is no longer installed to retest.] The discriminating probe, which works even while out of credits: a valid model reaches the
usage-limit error; an invalid one stops at "not supported". Always include a known-bogus control.

**Accepted residual:** Luna now builds and reviews, so an iterating round on Codex-built code is
self-review. Accepted for ordinary reversible work; the Sol money gate stays independent. Mason
declined the optional "Luna-built code reviews on Sol" rule — reopen if defects start slipping.

**A gate-identity change cannot satisfy its own new requirement.** The guard gating this merge is
`main`'s copy (hooks load from the session's project dir), so while the PR is open `main` still
demands `gpt-5.6-sol` and a branch-minted `gpt-6-sol` proof is correctly rejected. Fails closed, but
**no agent can merge this PR** — Mason merges it by hand, the same escape used when an agent merge
gate is structurally stranded. Do NOT widen a validator to accept both models to get around it; if a
human merge is ever unavailable, the alternative is a two-step accept-both → narrow migration.
[Update 2026-09-26: this is now history — #796 merged to `main` on 2026-09-26 (`bf320639f`), so
`main` now demands `gpt-6-sol` at `high` (`REQUIRED_CODEX_MODEL` in
`.claude/hooks/migration-apply-lib.mjs`). The lesson above still applies to any future change of the
gate's own identity.]

**Not yet proven:** no end-to-end GPT-6 review has run (credits reset 2026-09-26). Run one Luna round
and one Sol gate before trusting this on money work. Note `xhigh` was never validated as an accepted
effort for `gpt-6-luna` — only the model name was. See `docs/changelog.d/2026-09-23-gpt6-model-routing.md`.
[Update 2026-09-26: the changelog's full "What is NOT proven" list has two more items this entry
left out — whether a GPT-6 model emits a *parseable terminal verdict line* (prose after it makes the
wrapper refuse, leaving the gate unreachable), and whether Luna reads a large inlined diff and
echoes the tail canary. Check all three on the first real Luna round and Sol gate. The changelog is
the corrected copy of this entry; where they differ, follow the changelog.]

**Adversarial review (Fable 5.1, 2026-09-25)** confirmed the gate code is sound — all enforcement
points agree, the Codex mirror imports the shared validator rather than duplicating it, and tests are
load-bearing — and caught the merge chicken-and-egg above, an over-authorized unattended merge job
(since made review-only), and several overclaims now corrected in the changelog.

## 2026-09-22 — the field-app row trigger keeps its group-wide date check; CodeRabbit's per-invoice relaxation is refuted

**Source:** Mason, 2026-09-22, after two adversarial Claude reviews of PR #762 and a measured PostgreSQL 17 reproduction.
**Decision:** `guard_field_app_invoice_season_date()` keeps its group-wide assertion in `20260914101000` and `20260914101100`; the per-invoice relaxation (CodeRabbit Major, PR #758) is reverted and refuted.
**Operative rule:** do not narrow it to the written row. It refuses some edits the per-invoice rule would allow (fail-closed, never wrong money) so a mixed-season group stays recoverable; the relaxation made a void-and-reissue-only stranded state reachable in one edit. The 2026-09-04 and 2026-09-08/13 decisions and the one-window APPLY-WINDOW RULE are unchanged.
**Evidence:** `docs/reference/migration-history.md`, "Group-wide date check: the 2026-09-22 measurement"; `prove-preview-field-app-season.mjs` PHASE 8h-mixed / 8i-mixed asserts both directions.

## 2026-09-20 — everyday code review moves to Luna at xhigh; Sol becomes a once-at-the-end gate

[Update 2026-09-26: the two-tier shape below still stands, but its model names are **superseded by
the 2026-09-23 entry** — iterating rounds now run on `gpt-6-luna` at `xhigh`, and the gate is
`gpt-6-sol` at `high`. The guards now hard-require `gpt-6-sol` / `high`, not `gpt-5.6-sol`. Exact
IDs live in `docs/reference/codex-model-tuning.md`.]

**Source:** Mason's decision in this session on 2026-09-20, driven by Codex token cost. He asked for
Luna at xhigh as the standing reviewer, with Sol reserved for genuinely complex work, and for money
work specifically: iterate on Luna until fully clean, then take exactly one Sol pass.

**Decision.** `gpt-5.6-luna` at `xhigh` is the default reviewer for every iterating review round, on
every kind of work. `gpt-5.6-sol` at `high` is no longer the everyday reviewer; it is the
once-at-the-end ship gate, run after Luna is clean, and only for a risky money / inventory / auth /
RLS / migration / permission / Edge Function or other business-critical diff (the full `AGENTS.md` set). An agent may escalate a round to Sol early for genuinely complex work
but must state the one-line reason.

**What was deliberately NOT changed.** The proof-identity checks in
`.claude/hooks/migration-apply-lib.mjs` (`REQUIRED_CODEX_MODEL` / `REQUIRED_CODEX_EFFORT`),
`.claude/hooks/codex-push-lib.mjs` (`proofValid`), their tests, and the `.codex/` mirror still
hard-require `gpt-5.6-sol` at `high`. Mason was offered the option of loosening them so a Luna proof
could satisfy the gates and declined. The asymmetry is the enforcement mechanism: the cheap tier
physically cannot satisfy the gate, so "Luna until clean, then exactly one Sol" holds even if an
agent forgets this entry.

**What this forbids/implies.** Luna reviews advisory-only, via `/codex-review` Step 3A or
`scripts/overnight-codex-gate.mjs` (default tier; `--sol` opts up). Never route a Luna round through
`scripts/write-codex-push-proof.mjs` — it unlinks the existing proof for the current HEAD when it
starts, so doing so destroys a valid Sol proof and mints one the guards reject. Never run a Codex
review with `-C <repo>` on an advisory path: repo agent-instruction files tell the reviewer to run a
review and it self-recurses (observed 2026-08-23); Step 3A runs from a neutral directory against a
frozen diff file with the CRX failure classes inlined. Do not "fix" the guards to accept Luna.

## 2026-09-08 — field-application date edits stay inside the invoice's filed season

**Source:** Mason's "continue 599" (September 8 Chicago), approving Codex's preceding recommendation to keep season immutability and refuse edits that cross October 1; exchange rechecked September 13.
**Decision:** an existing field-application invoice keeps its filed season; its date may move within that season but not across October 1, and every writer refuses a change to the filed season. New generic invoices take their season from their date (dedicated job/blend creators are the documented exception); preview and save follow the same rule. An unchanged stored date is not a date edit (September 13).
**Scope:** supersedes only the September 4 accepted consequence of editing across October 1; no re-seasoning, group price unification, or revival of #591.
**Full source and clarification:** `docs/reference/migration-history.md`, "Filed-season rule: the 2026-09-08 source and 2026-09-13 clarification".

## 2026-09-05 — the 2026-08-12 live-SQL-guard maintenance producer is retired without being applied

**Source:** Mason's decision on 2026-09-05, after the 2026-09-05 analysis recorded in `docs/manual/KNOWN_ISSUES.md`.

**Decision.** `scripts/apply-live-testdata-maintenance-20260812.mjs` is to be deleted through its own `--retire-producer` lane (one local file deletion; the script never touched the database in any lane), together with its test and its three snippet inputs. Its apply lane never ran, and its snippets did not cover the classifier defects found on 2026-09-02, so applying it would not have repaired the live false positives. The deletion is executed in the commit that follows this record, because the retire lane only runs against a reviewed commit that still contains the producer; `docs/manual/KNOWN_ISSUES.md` tracks whether it has landed. [Update 2026-09-26: landed — PR #622
merged 2026-09-05 and the script is gone from the repo, so the "no longer requires a blob re-pin"
sentence below now applies.]

**What this forbids/implies:** do not revive the producer or its snippets; a classifier repair is a new, ordinary reviewed change against `.claude/hooks/live-testdata-lib.mjs`. The by-name deny rules that still name the retired path in the three guard files stay as they are until a separate guard change removes them. Once the deletion lands, editing `.codex/hooks/production-action-guard.mjs` no longer requires a blob re-pin.

## 2026-09-04 — an invoice is priced at the season IT is filed under, even when that splits a field application

**Source:** Mason's decision in the building session on 2026-09-04, put to him as one question with
the concrete money consequence stated, after both `rls-security-reviewer` and
`migration-drift-reviewer` raised it against `20260904180000_invoice_season_follows_invoice_date.sql`
and the container prover reproduced it as an OBSERVED outcome (PHASE 6d), not an inference.

**Decision.** The application fee on a field-application invoice is priced at the season **that
invoice** is filed under — never at an independent clock read, and never at the season of some other
invoice in the same group. An edit never re-seasons an existing invoice.

**The accepted consequence Mason was shown and chose.** A field application billed in one season and
then edited across October 1 *while adding a grower* produces one invoice group whose members are
filed under two different seasons and therefore billed at two different per-acre rates — observed in
the prover as the pre-existing grower at 1111c/acre (season 2026) and the added grower at 2222c/acre
(season 2027) on one application, one group, one date. This is rare, is not part of the 2026-09-30
window that migration closes, and was chosen over the two alternatives because it **never rewrites an
existing invoice**: forcing one season across the group would make the added invoice disagree with
its own date, and re-seasoning the whole application would move already-issued invoices onto a
different year-end statement.

**Operative rules.** (1) Do NOT "simplify" the field-application save to derive one pre-loop season
and feed both the invoice stamp and the `customer_application_rates` lookup from it — that is the
exact design the prover reproduces as a defect in PHASE 8d, and no static guard catches it. The
stamp comes from `v_season` (the invoice date's season); the rate lookup binds to `v_invoice_season`
(the season the row carries, returned by the INSERT and read back from the UPDATE). (2) Do NOT add
`season = …` to that function's UPDATE branch. (3) A related accepted residual stands: if no
`customer_application_rates` row exists for the filed season, the fee falls back to the service
default silently — pre-existing behaviour, newly reachable, observed in PHASE 6e.

## 2026-09-04 — Agent instructions use a lean shared contract and task-routed detail

**Source:** Mason's request to analyze the CRX documentation setup against current Codex and Claude guidance, make `AGENTS.md` as lean as possible, prefer simple readable code, and explicitly design for an owner who cannot review code.

**Decision.** `AGENTS.md` remains the short shared contract for durable owner, authority, safety, CRX hard-rule, verification, and routing behavior. Detailed procedures, examples, model tuning, and volatile facts load only when the task needs their workflow or reference file; deterministic requirements stay in hooks, tests, and CI. `CLAUDE.md` remains a small Claude-only router that imports the shared contract.

**Claude tuning move.** The former `CLAUDE.md` Model Tuning section, including its concise response behavior, delegation budget, review-prompt rules, and effort mapping, moved to `docs/reference/claude-model-tuning.md`. The literal `<tone_preference>` wrapper is retired; its operative behavior remains in `AGENTS.md` Owner Communication and the on-demand tuning reference. Claude keeps Mason's existing one-time pre-code plan checkpoint for multi-file or risk-sensitive work. Codex keeps its standing authority to proceed after a short plan and must not require repeated nudges.

**Machine-wide Codex contract.** Mason's same request also authorized trimming `C:\Users\mason\.codex\AGENTS.md`, which affects every local Codex project, not only CRX Manager. The file now keeps only cross-project owner communication, authority, safety, quality, and proof rules; CRX-specific instructions remain in this repository. Verified 2026-09-04: the active file is SHA-256 `870CAAD0F309757A6D5205A0F91C7C0B91D57604BF7427A5670428B8703EC94D`. Recoverable snapshots are `C:\Users\mason\.codex\backups\20260904-codex-behavior\AGENTS.md` (before, SHA-256 `B8715E9934B4161838C6153448C8AD0730D5E31EBA104C762A7D37E721A6777C`) and `AGENTS.after-lean-20260904.md` in the same folder (after, same hash as the active file). Future machine-wide edits require a fresh owner request and a recoverable before/after record because they can affect FarmRx and every other project.

**What this forbids/implies:** do not re-expand always-loaded files with task procedures already routed elsewhere; do not remove a hard rule without moving or superseding it; do not present findings from a checkout behind `origin/main` as current; and do not make Mason name files, select technical implementations, or paste setup prompts. Delegation routes to `docs/workflows/AGENT_COLLABORATION.md`, while every code change routes through the lightweight coding guide so settled decisions and known issues are checked without loading the full safety rulebook. `scripts/check-agent-guidance.mjs` enforces size budgets, critical rule presence, and valid routing paths.

## 2026-09-03 — accepted the Codex HIGH on the Section 9 apply window; a lock-then-check migration needs a quiesced rollout

**Source:** Mason's in-chat acceptance on 2026-09-03 ("yeah accept it and write up the rule"),
after the exact-SHA `gpt-5.6-sol` push-proof review of PR #535 at `1e1c645e9` returned
`CODEX_PROOF_VERDICT: BLOCKERS` with one HIGH.

**The finding, which is correct.** `20260831160000` (and `20260831233000`, same shape) takes
`LOCK TABLE public.idempotency_keys IN SHARE ROW EXCLUSIVE MODE` and *then* checks for legacy
unbound receipts. `SHARE ROW EXCLUSIVE` does not conflict with `ACCESS SHARE`, so the old
`reverse_receiving_record` body's opening plain `SELECT` on that table passes straight through the
lock. A legacy reversal already in flight could therefore clear the migration's preflight, run the
OLD body without the new closed-period, active-vendor-bill and audit-snapshot protections, delete
the receiving record and photos, and block only at its final receipt `INSERT` — resuming after the
migration commits and leaving an unbound receipt no later migration rechecks. A real, narrow
data-loss and financial-integrity window.

**Decision: accepted as a closed residual, not remediated.** Two reasons. It describes the
*rollout procedure*, not the code — Codex's remedy (quiesce, drain, apply, verify, restore) is a
procedure for an apply that already completed, and an applied migration must never be edited. And
the window was demonstrably never entered: at both applies (2026-09-03 02:39Z and 12:47Z) there was
zero app activity. Verified three independent ways — `idempotency_keys` had **0** rows created that
day against 52 total whose newest was 2026-08-18 (so the table is not purged; that is real absence,
not missing evidence), `financial_audit_log` had **0** rows since 2026-09-02 12:00Z (226 rows total,
newest 2026-08-19 06:00:00Z), and `receiving_records`' newest row is 2026-06-10 20:58:54Z out of 130
— nothing created after it. State that boundary precisely: a `created_at >= '2026-06-10'` query
returns **1**, not 0, because the newest row falls on that date. Nearly three months of no receiving
activity, let alone inside a lock window measured in seconds.

**The operative rule this implies — apply it to future migrations, which is the whole point of
accepting rather than dismissing:** when a migration replaces a function whose OLD body writes to a
table the migration itself locks, the lock does not serialize the old body. Anything the old body
does *before* its first conflicting write runs unprotected. Such a migration needs a genuinely
quiesced rollout — stop the relevant traffic, drain in-flight executions, apply, verify no unbound
receipts or orphaned deletions were produced, then restore traffic — and a concurrency proof that
exercises a legacy call which has already passed its receipt lookup when the migration begins.
Taking the lock earlier in the file does not fix this; only quiescing does.

**What this does not license.** This is not a precedent for merging past a Codex BLOCKER. It was
accepted because the risk was measured as unrealised and the remedy was unavailable, both recorded
above. A BLOCKER whose risk is live, or which names a fixable defect, still parks the change.

## 2026-09-03 — invoice payment terms run from the INVOICE DATE; the UTC hole is a separate, smaller issue

**Source:** Mason's decision on 2026-09-03, put to him by the orchestrator session as one question
with the concrete consequence stated (the one affected invoice keeps its invoice-date-based due date
and stays flagged overdue; the row is named in the live ledger, not in this public repo),
after this session's read-only investigation of a `codex-transaction-review` finding. The decision
was relayed to the building session by the orchestrator; the live apply of the resulting migration
still waits for Mason's typed OK in the applying session, as every apply does.

**Decision.** When an invoice is entered later than its invoice date, the payment terms run from
the **invoice date printed on the invoice**, not from the day it was posted in the system. The
shipped posting RPC already does exactly this (`_post_invoice_impl_20260714`:
`due_date = COALESCE(due_date, invoice_date + terms days)`, `20260702160000_a8_terms_to_due_date.sql:133`),
so the posting RPC is **deliberately unchanged**, no invoice row is corrected, and the client is
untouched. The 2026-07-16 spec's "posting date + 30 days" wording was written when the two dates
coincided (same-day draft-and-post); the spec now carries an amendment saying so. **Do not
"correct" the code back to the posting date** on the strength of that spec.

**Two separate issues arrived in one report; keep them separate.** (1) The *basis* question above
affected exactly one live invoice (invoice-dated roughly four months before it was posted; the
invoice number and its dates are live business data and are deliberately not recorded here), and
only because it was deliberately backdated by four months — not because of any timezone. (2) The
*timezone* mechanism the report warned about — the live database clock is UTC, so a late-evening
Chicago save is already "tomorrow" — affects **zero** live invoices: 0 of 3 posted invoices were
posted across the UTC/Chicago day boundary (both sides tested read-only on 2026-09-03), and both
invoice screens send the browser-local date rather than asking the server for one. The only real
UTC hole is four server-side fallbacks that stamp `invoice_date = CURRENT_DATE` when a payload
omits the date (`_price_order_below_cost_impl_20260810`, `_save_invoice_lineage_unaware_impl_20260827`,
`_save_field_app_invoice_impl_20260714`, `_save_field_app_split_invoice_impl`); migration
`20260904160000_invoice_date_fallbacks_chicago.sql` moves those to the America/Chicago business
date per the ~2026-07-10 rule below. Anyone re-reading the original finding should not conclude
the due-date code is still wrong.

**What this forbids/implies:** the posting RPC's `invoice_date + terms` rule is settled; a future
change to a posting-date basis is a new owner decision, not a bug fix. `invoice_date` must always
be a Chicago business date on the server — a new `CURRENT_DATE` fallback for it is a bug. The
split-invoice body's third `CURRENT_DATE` (a commission-record date) was outside this decision and
is tracked as a follow-up in the changelog entry, not silently changed.

## 2026-09-03 — the risky-content gate stays loud; the parked prose exemption is retired

**Source:** Mason's in-chat answer on 2026-09-03 ("yes to all three") to the question "leave the
gate strict?", from `docs/audits/2026-09-02-github-branch-cleanup-audit.md` (removed 2026-10-28; listed in `docs/audits/2026-10-28-removed-finished-docs.md`) §1 item 8 (K2).

**Decision.** The `codex-push-lib` risky-content scan keeps flagging money/security words in
prose. The parked "content-gate prose exemption" (`claude/guard-content-scan-and-savegate-flake`,
tip `480dc106e`, refused twice by `gpt-5.6-sol`) is retired; the branch is deleted and its tip
preserved as `archive/2026-09-03/guard-content-scan-and-savegate-flake`.

**Why.** Two designs for the exemption were each found to reopen a real bypass; the only safe
alternative on record is an explicit allowlist built on PR #463's stateful parser, never a suffix
rule. A gate that occasionally flags a docs PR costs one Codex proof; a gate with a hole costs a
money regression. Mason chose the loud gate.

**What this forbids/implies:** do not revive the suffix-based exemption or re-open it as "just
skip `.md`". A docs-only PR the gate flags is merged by Mason on green CI or waits for a proof.

## 2026-09-02 (later) — `overnight` is REMOVED from the freeze list; the narrowing is abandoned

**Source:** Mason's in-chat decision on 2026-09-02, put to him after a fourth review round proved
the narrowed pattern still froze ordinary questions. He chose removal — which is what he had asked
for originally, before the narrowing was proposed to him.

**Decision.** `overnight` no longer appears in the `strong` list of
`.claude/hooks/autopilot-intent-reminder.mjs` in any form. This **supersedes the two entries below
it** from earlier the same day, which are kept as the record of why the narrowing was attempted.

**Why.** Three attempts to keep the word as a narrowed pattern were each defeated by a phrasing the
previous round had not considered: the bare word, then punctuation-as-terminator
(`investigate the overnight: flag behavior`), then general prepositions
(`overnight in the documentation is misspelled`), and finally nominal use at a sentence end —
`what is overnight?`, raised as P1 by Codex and Major by CodeRabbit, and confirmed by running the
real hook. That last one is the ORIGINAL defect, not a marginal case: asking a question about the
feature still froze the session for 45 minutes with no exit but arming autopilot.

A guard written as a text pattern over free-form input does not converge. Same shape as the
`git clean` carve-out (six rounds) and the same judgement as removing the Governed Autonomous
Software Factory, which went partly because "casual words like 'factory' or 'overnight' flipped
governed state".

**What was given up, knowingly.** `run this overnight` alone no longer latches the handshake. The
`triggers` list still matches the bare word, so it still injects the arm-autopilot reminder — the
pre-latch behaviour, not a silent loss. A missed latch costs a reminder; a false latch costs a
45-minute lockout whose only exit is the thing the handshake exists to prevent.

**Operative rule.** Do not reintroduce `overnight` to `strong` in any form. Every phrasing the
removed patterns once accepted is pinned as non-latching in `prompt-hooks.test.mjs`, and
`hook-router.test.mjs` pins both halves end to end — the word reminding but not latching, and a
real request (`im going to bed, keep working`) still latching. A genuinely new class of failure —
the latch firing from something other than prompt text — is a different matter.

## 2026-09-02 — `overnight` is a topic word, not a freeze signal (SUPERSEDED by the entry above)

**Source:** Mason's in-chat approval on 2026-09-02 ("yes drop the word overnight from the freeze
list"), after the defect froze the same session twice inside ten minutes.

**Decision.** The bare `/overnight/` is removed from the `strong` list in
`.claude/hooks/autopilot-intent-reminder.mjs` and replaced with a lookahead that fires only on the
adverbial use — `overnight` ending its phrase, as in "run this overnight". A plain deletion was
implemented first and rejected by `hook-router.test.mjs:53`, which already pinned "run this
overnight" as a latching request: dropping the word wholesale would have dropped that coverage too.

**Why.** The latch writes `OVERNIGHT-INTENT.flag`, and `unattended-autopilot.mjs` then blocks
Bash/Write/Edit for 45 minutes. `review-proof-guard.mjs` refuses every command that would clear the
flag — PR #548 established that this has no shell escape *by design*, after two `gpt-5.6-sol`
reviews returned BLOCKERS on a sanctioned clear-script and Mason removed it. So a false latch leaves
arming autopilot as the only unblocked path, which is precisely the failure the handshake exists to
prevent. #548 corrected the misleading deny message but did not touch the word list that causes the
false latch.

A bare noun is the one shape that can appear in a question *about* the feature. It fired on "i
think the overnight flag is gettign worked on you might investigate" and again on the approval to
make this very change. This is also not a new observation: the Governed Autonomous Software Factory
was removed on 2026-08-07 partly because "casual words like 'factory' or 'overnight' flipped
governed state".

**Operative rule.** A pattern is admitted to `strong` only if it is a phrase Mason can be USING but
not NAMING — first-person, imperative, or (for `overnight`) grammatically adverbial, so it cannot
occur in a question about autopilot. Split by grammar, never by a list of banned phrasings.

The `overnight` test needs **two** signals and CodeRabbit proved on PR #565 that one is not enough:
a lone lookahead let `investigate the overnight: flag behavior` through (a colon read as a
terminator when it introduced a noun), while tightening that lookahead dropped real requests like
`work overnight for me`. So it now requires NOT-NAMED (no determiner or quoting word immediately
before — the closed half, since determiners are a fixed set and nouns are not) AND ADVERBIAL (ends
the phrase, or the next word opens a clause). Each covers the other's gap, which is why the follower
set can afford to be generous. `this`/`that` are deliberately not determiners here.

Where the two disagree, prefer MISSING a real request: a miss degrades to the arm-autopilot reminder
`triggers` still injects, while a false freeze can only be escaped by arming autopilot. But a miss
is not free either — an unattended run then stalls for permission later, which is the original
complaint — so do not narrow it further without re-running the end-to-end proof.

Do not restore a bare `/overnight/`, and do not "simplify" either half away. `prompt-hooks.test.mjs`
pins every direction (the two verbatim freezing prompts and six noun-modifier mentions must not
latch; four hands-free phrasings and seven adverbial `overnight` requests must),
`hook-router.test.mjs:53` independently pins "run this overnight", and each half has a mutation that
reddens a case the other half cannot catch.

## 2026-09-02 — the CodeRabbit gate is `pull_request_target`-ONLY; never add a review trigger

**Source:** Mason's in-chat approval on 2026-09-02 ("yes remove it and take it through"), after the
flaw was proven on PR #516 rather than argued. Shipped in #516 (`f2307fbf9`).

**Decision.** `.github/workflows/coderabbit-final-review.yml` triggers on `pull_request_target`
and nothing else. Do **not** add `pull_request_review`, or any other pull-request event, back to
it — and do not re-litigate this as a missing feature.

**Why.** The job holds write scopes — `issues: write` and, since 2026-09-03, `pull-requests: write`
(the labels and the one review comment live on a pull request, and GitHub gates those endpoints on
the *Pull requests* permission; see the 2026-09-03 changelog entry). That is only defensible because `pull_request_target`
selects the workflow YAML from the DEFAULT BRANCH, so a pull request cannot supply the steps that
run. `pull_request_review` does not behave that way: it selects the YAML from the PULL REQUEST's
own ref. Checking out the default branch inside the job does not rescue it, because the step doing
that checkout would itself come from the PR. A PR editing the workflow could therefore run its own
steps with the job's write token on any submitted review, bypassing the frozen-head, required-check
and one-shot validations the gate exists to enforce.

**The proof, because this is the part worth keeping.** The workflow file did not exist on `main`
at all, and a run of it still appeared and succeeded:

```text
event=pull_request_review
head_sha=8ddcd9aeea...                              # the PR's commit
head_branch=codex/coderabbit-ready-label-20260830   # the PR's branch
path=.github/workflows/coderabbit-final-review.yml
conclusion=success
```

A file absent from `main` cannot have come from `main`. To re-check this on any run:
`gh api repos/<owner>/<repo>/actions/runs/<id> --jq '.event, .head_sha, .head_branch, .path'`.

Two automated reviewers disagreed and the run settled it: the GitHub Codex connector rated it P1,
while the `write-codex-push-proof.mjs` CLI review returned CLEAN — it verified the
`pull_request_target` path ("executes only trusted default-branch code") and generalised to the
whole workflow. When reviewers disagree about a trigger, go read a real run's `event` and
`head_branch`.

**Blast radius, stated honestly.** Limited here: only Mason and his agents can push branches to
this repo, and anyone who can do that could already edit labels and comments directly. The fork
case was not fully verified. This was "a gate whose stated guarantee is false on one path", not a
live break-in route — which is why it was fixed before merge rather than handled as an incident.

**What was given up.** The removed path re-validated gate state when a review was submitted,
largely policing approvals — already near-vestigial after the required review was removed earlier
the same day (see the entry below). `runReviewAuthorization()`,
`blockCodeRabbitAuthorizationAndReconcile()`, `blockCodeRabbitAuthorizationAndReset()` and their 19
tests were deleted with it (net −908/+65). Git history keeps them if the feature is ever rebuilt
behind a default-branch-sourced mechanism.

**Operative rule.** The trigger list is pinned by two mutation-tested guards, so this is enforced,
not merely written down: `no pull-request event other than pull_request_target triggers this
privileged workflow` parses the `on:` block, and `the gate refuses to run on any event other than
pull_request_target` drives `run()`, which fails closed rather than silently reconciling. Re-adding
the trigger alone does not revive the path — it turns both tests red.

## 2026-09-02 — The required review on `main` is removed; CI becomes the merge gate

**Source:** Mason's in-chat request on 2026-09-02 ("we need to remove the requred review setting
for a pr merge on github"), and his choice, when the scope question was put to him, to keep running
CodeRabbit but stop letting it block a merge.

**Decision.** `required_pull_request_reviews` was deleted from classic branch protection on `main`.
A pull request now merges with no approving review. Verified live immediately after the change:
`reviews_required: false`, while `SQL Migration Validation` and `Lint, Type Check, Test, Build`
remain required, `strict` (branch up to date) stays on, and force-push and deletion stay blocked.
The `protect-main` ruleset was not touched and its bypass list is still empty.

**Why.** The approval requirement was the only merge gate that could wedge with nothing green to do
about it. CodeRabbit is a shared, rate-limited fleet allowance; when it was down, throttled, or
stuck, `main` became unmergeable, and the only escape was the 2026-09-01 administrator override —
a control reserved to Mason by hand and forbidden to every agent. That made routine landings depend
on Mason being at a keyboard. Removing the requirement moves the gate to the checks that actually
run on every commit.

**What replaced it.** CI. `Removing the review did not remove the tests` is the operative sentence:
the required status checks, the up-to-date requirement, and the force-push/deletion blocks all
still bind everyone, including Mason. Policy that CodeRabbit reviews each frozen candidate and its
real findings get fixed is unchanged — it is now held by convention and by the merge gates rather
than by GitHub.

**The half that stayed hard.** Both merge gates (`pr-merge-guard.mjs` via `pullRequestReviewBlocked`
in `codex-push-lib.mjs`) deny any merge whose `reviewDecision` is `CHANGES_REQUESTED`. **Operative
rule: a missing review no longer blocks a merge, but an unresolved objection still does.** Merging
without an approval emits a stderr notice instead of a denial. The predicate deliberately does not
fail closed on a null verdict — `null` is now what GitHub returns for an unreviewed PR, so treating
it as a block would rebuild the deadlock; the fail-closed floor lives upstream in `gateRequest`,
which denies outright when the PR's JSON cannot be fetched at all.

**Supersedes the 2026-09-01 entry below.** The manual override existed only to escape a stuck
review; with no required review there is nothing to escape. `enforce_admins` remains off, and both
gates still hard-deny `gh pr merge --admin` — an override path no agent takes regardless of what it
currently buys.

**Residual, stated because it is load-bearing.** The ruleset still sets
`require_extra_approval_for_unattributed_changes: true`, so a PR whose commits GitHub cannot
attribute to a known account can still demand an approval. That is a narrow path, not the general
rule, and clearing it is Mason's by hand.

## 2026-09-01 (end of day) — SIX adversarial rounds on the enforcement-surface rule, then a deliberate stop

**Mason's decision, 2026-09-01, after the sixth round: fix what that round found, then stop
commissioning rounds.** Do not reopen this by running more adversarial reviews at it; the remaining
gaps are recorded in `KNOWN_ISSUES.md` and in the round-6 changelog entry, and closing them is not
what a command-text rule can do.

**What the cap does and does not cover — read this before concluding the cap was broken.** It caps
reviews *this project commissions*. It does not silence the **Codex PR-review connector**
(`chatgpt-codex-connector`), which the Codex cloud settings configure to review on PR open and on
each push, and which is not a commissioned round.

**That is Codex, NOT CodeRabbit — do not generalize this to CodeRabbit.** `.coderabbit.yaml` sets
`reviews.auto_review.enabled: false` for both public repos, so CodeRabbit reviews only when someone
posts an explicit `@coderabbitai review` after the candidate commit is frozen. Nothing here excuses
skipping that trigger; expecting a CodeRabbit review to appear on its own is how a PR sits unreviewed.

The Codex connector went on to report further real bypasses on PR #530 — `rg --pre`, and later
`git -c diff.external=… --ext-diff` and `git grep --open-files-in-pager=…`, each executing an
arbitrary program against a protected file (all three reproduced as real deletions), and doubled path
separators (`.github//workflows/…`) defeating the matcher — plus several defects in the guard-claim
ratchet itself. Those were fixed, because
**fixing a finding that has already been delivered is not commissioning a round.** The changelog
entries and the test comments number those findings by review round for traceability, which is why
they say "seventh"; that numbering describes the reviews that happened, not a decision to reopen the
cap. The cap stands: do not commission an eighth.

Each of six independent exact-SHA `gpt-5.6-sol` reviews found a REAL bypass in the rule that replaced
the deleted lock. In order: a destructive-verb blocklist that `cp`/`tee`/`sed -i` walked past; `..`
traversal (a bypass the deleted lock had already closed once, lost in the port); read-only heads that
write a named file (`node -e`, `sed 'w'`, `sort -o`, `find -fprintf`, `awk '>p'`); command wrappers
and output-operand utilities (`command cp`, `uniq in out`, `yq -i`, `npx rimraf`); a protected path
as a flag's VALUE (`git diff --output=`); a forged command name (`scripts/cat`, and a shell function
shadowing `cat`); and finally nested execution (`echo $(rm …)`, `PATH=/tmp:$PATH`).

**The lesson is the pattern, not any single finding.** A guard that inspects shell command text can
always be fooled by a shell that rewrites its own commands, so this class of rule converges slowly
and never finishes. Three of the seven defects were things the DELETED lock had already solved and
this rewrite dropped — porting a guard is where its hard-won cases get lost, and a diff of what the
old one handled would have caught all three cheaper than review did.

**Operative rules:**

- This rule is a speed bump. The boundary is GitHub branch protection, required checks, and review.
  Do not describe it otherwise, and do not remove an `ask` entry on its strength.
- Adding a verb, flag, or head to it is almost always the wrong instinct. Ask instead whether the
  SHAPE is wrong — positional-versus-flag-value, bare-versus-path-qualified head, and outer-versus-
  nested execution each closed a whole class where an enumeration would have closed one case.
- Six rounds is the recorded ceiling for adversarial iteration on a guard of this kind. If a future
  guard needs more than that, the design is wrong, not the implementation.

## 2026-09-01 (later the same day) — the guarded-surface lock is DELETED; `review-proof-guard` absorbs its real coverage

**Closes the open question in the two entries below, and supersedes both.** `guarded-surface-lock.mjs`,
`guarded-surface-lib.mjs`, its test, and `scripts/guard-unlock.mjs` are removed. There is no unlock
protocol any more; do not reintroduce one. The 2026-08-25 `ask` tier stays exactly as it is — it was
always the real gate, and nothing here weakens it.

**Mason's decision, 2026-09-01, after being shown the evidence below.**

**Why.** Three independent lines of evidence pointed the same way.

1. **It was never a boundary.** Proven 2026-08-31 by direct reproduction: with the surface LOCKED, a
   five-line script writing through node's `fs` created a file inside `.claude/hooks/` and the hook
   never fired. It inspects the arguments of tool calls; code an agent writes and then runs does its
   writing inside its own process, where no tool call exists to inspect.
2. **It failed OPEN exactly when it mattered.** A `SyntaxError` in its rule book killed the hook
   process before `deny()` existed, so it emitted nothing — and a PreToolUse hook that emits no
   decision is not a denial. Reproduced in isolation (exit 1, empty stdout). Its disabled state was
   indistinguishable, from the agent's side, from its working state.
3. **It failed CLOSED catastrophically the rest of the time.** Registered under `matcher: "*"`, a
   runtime error in the rule book denied EVERY tool call in the session, including the ones needed to
   repair it. That happened twice in fifteen minutes during ordinary two-step edits, and each recovery
   required Mason to run a shell command outside the agent. A safety control whose normal failure mode
   is a total outage costs more than the speed bump it buys.

An exact-SHA `gpt-5.6-sol` review of the narrowed lock returned BLOCKERS with three HIGH findings —
the read-only allowlist permitting `node -e` writes, uninspected process-input channels, and the
module-load fail-open — and recommended, unprompted, that "command-text filtering can remain only as
defense in depth." It reached the same conclusion from a cold read.

**What replaced it, so this is not a net loss of coverage.** `review-proof-guard.mjs` already blocked
destructive shell writes everywhere under `.claude/` — verified live: `echo test > .claude/hooks/x`
was refused by the *proof guard*, not by the lock. So the lock's genuinely unique reach was four
paths, now denied by the same proven machinery: `.husky/**`, `.github/workflows/**`, `.codex/hooks*`,
`.coderabbit.yaml`. `.claude/hooks` is listed with them as well, because the lock also caught the
overwrite verbs that carry content from history or a patch file — `git checkout|restore|apply|am|rm|mv`
and `patch` — which the older `.claude` state-dir rule does not. Missing that would have been a silent
loss; it is covered and mutation-tested.

**Operative rules:**

- Enforcement files are gated by TWO things and no third: the `ask` tier for native `Edit`/`Write`,
  and `review-proof-guard.mjs` for destructive/overwriting shell and MCP routes. Reads are always
  allowed on both.
- Do not build another self-protecting hook over these files. The pattern was tried, hardened across
  five adversarial rounds, and removed. If a gap needs closing, extend `review-proof-guard.mjs`.
- **A `matcher: "*"` hook is a session-wide single point of failure.** Any hook registered that
  broadly must be trivially simple, or a bug in it takes down every tool call. That is the general
  lesson, independent of this lock.
- The durable boundary is unchanged and is not in this repository: GitHub `protect-main` branch
  protection, required checks, and formal review. Repository hooks are defense in depth.
  [Update 2026-09-27: the 2026-09-02 entry removed the required review, but it is back — the
  2026-09-26 autonomous-landing entry makes the merge gates require CodeRabbit's APPROVED verdict on
  the exact head, and the `protect-main` ruleset again requires one current approving review (read
  2026-09-27).]

## 2026-09-01 — the guarded surface is NARROWED to hook/registration files; whether the lock survives at all is an open owner decision

**SUPERSEDED the same day by the entry above — the lock was deleted rather than kept narrowed.**
Retained because the narrowing rationale explains what is and is not worth guarding.

**Amends the 2026-08-31 entry below.** That entry's "operative rules" list a guarded set including
`package.json`, `package-lock.json`, `scripts/(check|validate|verify)-*`, and the proof/review
runners. Those are **no longer guarded**. The rest of that entry — especially the CORRECTION that
this is a speed bump and that the `ask` tier stays — is unchanged and still governs.

**What was removed, and why.** Each dropped path was reachable a second way (`npm pkg set`, a
swapped dependency, a rewritten validator), so guarding the *file* was never a boundary — it was a
speed bump layered on a speed bump. Meanwhile they are the files ordinary work touches most, and the
cost was concrete: `npm install` died, and a `package.json` merge conflict could not be resolved at
all, because git's `>>>>>>>` markers parse as a shell redirect *into* the guarded file. The `ask`
tier still gates native `Edit`/`Write` on `package.json`. What remains guarded is the set with no
second path: hook files, hook registration and the permission manifests, `.husky/`, CI workflows,
`.coderabbit.yaml`, and the lock's own unlock switch and unlock record.

**Also fixed:** reading a guarded file through `Read`/`Glob`/`Grep`/`NotebookRead` is now allowed
outright (`READ_ONLY_TOOL_NAMES`). The path scan had been judging any tool carrying a `file_path`,
so a plain `Read` of a hook was denied by a guard whose own refusal text promised that reading was
always fine. The refusal text also claimed "an agent shell cannot run" the unlock; that was
disproved on 2026-08-31 and now reads as friction, not a boundary.

**The finding that reframes the whole thing.** The lock **fails open** on a `SyntaxError` in its own
rule book — the static `import` precedes the `try`/`catch`, so the process dies before `deny()`
exists, emits nothing, and a PreToolUse hook that emits no decision is not a denial. Reproduced in
isolation: exit 1, empty stdout. It fails *closed* on a runtime error, which is worse in a different
way — it denies **every** tool call in the session, including the ones needed to repair it, and
recovery took a shell command from Mason outside the agent. That happened twice in fifteen minutes
during ordinary two-step edits. Full detail in `KNOWN_ISSUES.md` (2026-09-01).

So the lock is strictest when healthy and silently inert when its rule book is malformed — which is
the state tampering produces. Routing the load-time case into the `try` via dynamic `import()` only
converts it into the lockout case.

**OPEN — needs Mason's decision. Recommendation on the table: delete the lock.** Its only coverage
the `ask` tier never had is shell/MCP writes to enforcement paths. But `review-proof-guard.mjs`
already denies destructive shell writes anywhere under `.claude/` — verified live on 2026-09-01,
where `echo test > .claude/hooks/zz-live-probe.tmp` was refused by the *proof guard*, not by this
lock. The genuine residual is therefore only `.husky/`, `.github/workflows/`, `.codex/hooks/`, and
`.coderabbit.yaml`, which could be added to an existing guard's deny list in a few lines — with no
unlock ceremony, no self-protecting rule book, no fail-open surface, and no way to brick a session.
Until Mason rules, the lock stays as narrowed and the `ask` tier remains the real gate.

## 2026-08-31 — control files are LOCKED by a hook, superseding the 2026-08-25 `ask` tier

**SUPERSEDED 2026-09-01 — the lock, its rule book, its test, and `scripts/guard-unlock.mjs` were
removed before PR #530 merged, so none of them ever reached `main`, and there is no unlock protocol; the 2026-08-25 `ask` tier was never replaced and still
gates `Edit`/`Write`, with `review-proof-guard.mjs` covering shell/MCP writes. See the 2026-09-01
(later the same day) "guarded-surface lock is DELETED" entry above.** Retained for the evidence of
why the lock failed.

**The 2026-08-25 `ask` tier is the control that applies today — keep it.** The lock described here
never reached `main`, so this entry's original plan never took effect. That plan read: it would
supersede item 3 of the 2026-08-25 entry below ("Control-file edits move to the `ask` tier") and
replace that entry's `Edit`/`Write` `ask` rules with a PreToolUse lock. It is recorded here as history only.

Mason asked to stop being prompted for approval on file edits. Investigating that produced three
findings, in order, and the third is the one that mattered:

1. **The `ask` tier only ever covered `Edit` and `Write`.** `.claude/settings.json` also grants a
   blanket `"Bash"`, so `sed -i` on a hook file, a `>` redirect over a manifest, or
   `git checkout <rev> -- .claude/hooks/…` was never gated at all. CodeRabbit raised this as a
   Major Security finding on PR #530 ("Gate Bash writes to enforcement paths"), and it is a real
   PRE-EXISTING gap that PR #530 surfaced rather than introduced.
2. **Removing the `ask` entries opened a two-step silent path.** Live `execute_sql`, live
   `apply_migration`, and pushes are auto-allowed, so the hooks are their only protection — and
   `review-proof-guard.mjs` deliberately permits ordinary hook/settings edits. An exact-SHA
   `gpt-5.6-sol` review blocked PR #530's first commit HIGH for exactly this: weaken a guard, then
   run the operation it gated, with no approval at either step. Keeping approval on the final
   deploy/merge tools does not close it, because the guard can be weakened first.
3. **`ask` semantics are mode-dependent, and one mode ignored them entirely.** As the 2026-08-25
   entry records, under `defaultMode: "dontAsk"` an `ask` rule is an auto-DENY. But a session
   running in bypass-permissions mode honours neither — during PR #530 the authoring agent edited
   `.claude/settings.json` freely. A protection that evaporates in one mode is not a boundary.

**Mason's decision, 2026-08-31 (revised the same evening — read the correction below before
citing this entry).** Add `.claude/hooks/guarded-surface-lock.mjs` (rule book in
`guarded-surface-lib.mjs`), which denies WRITES on every channel — Bash, native `Write`/`Edit`, MCP
path fields, `apply_patch` destinations — in every permission mode including bypass mode. **Reads
stay allowed**, unlike `review-proof-guard.mjs`'s deny-every-mention, because agents inspect hooks
constantly during normal work.

**CORRECTION, same evening: this is a speed bump, NOT a boundary — and the `ask` entries stay.**
The lock was first built to replace the `ask` tier, on the premise that it could not be
circumvented. Three rounds of exact-SHA `gpt-5.6-sol` review dismantled that premise, and the
decisive one was reproduced directly rather than accepted on the reviewer's word: with the surface
**locked**, a five-line script writing through node's `fs` created a file inside `.claude/hooks/`
and the hook never fired. It inspects the ARGUMENTS OF TOOL CALLS; code that an agent writes and
then runs performs its writes inside its own process, where no tool call exists to inspect. The TTY
unlock is no stronger — a reviewer with PTY allocation can satisfy `isTTY`, and the confirmation
phrase is a literal in the source.

This is the same residual gap `review-proof-guard.mjs` already documents about itself: a
string-matching guard over tool commands stops named and accidental writes, not a determined agent
that hides the target from the command text.

**Operative consequence:** the `ask` entries for these paths REMAIN. Removing them in favour of the
lock would have been a net weakening, because under `dontAsk` an `ask` rule is a real denial for
`Edit`/`Write` while the lock is bypassable. The lock is kept as defense in depth — it closes the
CodeRabbit Major finding that blanket `Bash` was never gated on these paths at all, which no `ask`
rule ever covered. Do not describe it as a boundary, and do not remove the `ask` tier on its
strength. The durable boundary remains GitHub branch protection plus review, exactly as for the
proof guard.

**Operative rules:**

- The guarded set is everything that can stop a guard running or change what it concludes — the
  2026-08-25 list minus `AGENTS.md` and `CLAUDE.md` (prose advises, it does not enforce), plus
  `package-lock.json`, `scripts/agent-manifest-parity.mjs`, `scripts/sync-agent-workflows.mjs`, and
  the lock's own `guarded-surface-lib.mjs` and `scripts/guard-unlock.mjs` — without which the lock
  would be decorative.
- `node scripts/guard-unlock.mjs --minutes N` opens the lock for tool-call writes. It needs an
  interactive TTY and a typed phrase, auto-expires (4h cap), reports `--status`, and closes early
  with `--lock`. Treat it as a deliberate speed bump for the ordinary path, **not** proof that only
  a human can open it: a PTY-capable agent can satisfy both conditions, and the phrase is a literal
  in the source. Because the `ask` tier stays, this is not the only thing standing between an agent
  and these files.
- Shell read/write is split by a fail-closed allowlist of read-only command heads. An unlisted head
  is a writer, so new verbs are denied without being enumerated — a blocklist reopens every time
  someone learns one.
- **This did not solve the complaint that prompted it.** The `ask` entries were never the source of
  Mason's prompts (in his normal `dontAsk` sessions they were silent denials), so what is actually
  prompting him remains unidentified — most likely individual hooks returning `ask`. Tracked as
  open; do not assume PR #530 addressed it.
- Known cost, accepted: changing a guard, a CI workflow, or a dependency now needs a deliberate
  unlock first, on top of the `ask` tier that already applied.
- **Do not treat a passing lock test suite as proof the lock holds.** It carried 166 green
  assertions, had been observed blocking its own author mid-task, and still had a fatal hole; the
  next review round found three more, and the round after that three more again. Self-written tests
  encode the author's model of the threat. Guard work gets an independent adversarial pass before
  anyone relies on it.

Source: PR #530, `docs/changelog.d/2026-08-31-guarded-surface-lock.md`, and the two superseded
entries in `docs/changelog.d/` from the same day.

## 2026-09-01 — Mason gets a manual review override on `main`; agents are locked out of it

**SUPERSEDED 2026-09-02 — the required review on `main` was removed, so there is no approval to
override; the merge gates no longer require `reviewDecision === "APPROVED"` and only refuse
`CHANGES_REQUESTED`. Still true from this entry: `enforce_admins` is off, both gates hard-deny
`gh pr merge --admin`, and the separate-credential fix stays declined. See the 2026-09-02 "required
review on `main` is removed" entry above. [Update 2026-09-27: approval is required again — since
the 2026-09-26 autonomous-landing entry the merge gates require CodeRabbit's APPROVED verdict on the
exact head, and the `protect-main` ruleset again requires one current approving review.]**

**Source:** Mason's in-chat request on 2026-09-01 ("add manual override as option in my github
account to get around the has to have a review"), and his choice of the "override + agent lockout"
option when the trade-off was put to him.

**Decision.** Classic branch protection on `main` no longer enforces its rules for administrators
(`enforce_admins: false`). Mason can therefore merge a pull request whose review is stuck, by hand,
using GitHub's "Merge without waiting for requirements to be met (administrators only)" control on
the PR page. The `protect-main` ruleset is unchanged and its bypass list stays empty, so the
required `Vercel`, `Lint, Type Check, Test, Build`, and `SQL Migration Validation` checks still
bind everyone. **The override skips the review, never the tests.** No other protection setting
changed: one approval, stale approvals dismissed on every push, approval from someone other than
the last pusher, branch up to date, no force-push, no deletion.

**Why.** The review requirement lived entirely in classic protection — the ruleset requires zero
approvals — so this was the one setting that could be relaxed to reach the review without touching
the automated checks. Mason authors the PRs, and GitHub does not let an author approve their own,
so when CodeRabbit is down, rate-limited, or wedged, nothing could approve and `main` became
unmergeable with no manual escape.

**The lockout is the load-bearing half.** The bypass is granted by admin rights on Mason's account,
and every Claude and Codex session runs on that same token — so opening it for him opened it for
them, which would have quietly reduced the whole CodeRabbit gate to advice. Both merge gates
therefore hard-deny `gh pr merge --admin` (before the PR is even resolved) and verify
`reviewDecision === "APPROVED"` directly, instead of inferring an approval from a CLEAN
`mergeStateStatus` the way they safely could while nothing could bypass. **Operative rule: an agent
may never use the override, for any diff or any deadline — a stuck review is handed to Mason with
the reason.**

**Caveat that must not be lost.** `reviewDecision === "APPROVED"` is bound to the current head only
because stale-review dismissal and require-last-push-approval are on. If either is ever turned off,
both gates must additionally verify that an APPROVED review's `commit_id` equals `headRefOid`.

**What the lockout is, honestly.** It is an honest-mistake net, not a boundary. Because agents
authenticate as Mason, the guards can only refuse the *commands* that would use the override — they
cannot withhold the capability. Codex's exact-SHA proof on this PR made that concrete by finding the
lockout bypassable through raw REST and GraphQL merge transports (denied by destination now, on both
guards). Codex's third pass then demonstrated a bypass no command guard can reach at all: a command
that builds the merge URL from separate strings.

**Mason declined the durable fix (2026-09-01).** Giving agents a separate non-admin GitHub
credential was put to him twice — at design time and again after that demonstration — and he chose
both times to keep the setup simple and accept the residual. **Settled: do not re-open or implement
the separate credential unless Mason asks.** The accepted mitigations are the guards, the required
Vercel/CI/SQL checks the ruleset still enforces on everyone, and Vercel's one-click rollback.
Detail in `docs/manual/KNOWN_ISSUES.md`.

**Proof.** Live protection and ruleset state read with `gh api` before and after. Guard behavior
covered by `.claude/hooks/pr-merge-guard.test.mjs` (66 assertions) and
`.codex/hooks/production-action-guard.test.mjs`, mutation-tested where the blob pin allows;
`npm run test:agent-workflows` green. Detail:
`docs/changelog.d/2026-09-01-github-manual-review-override.md`.

## 2026-09-01 — the write-time actor-binding guard is CAPPED as best-effort; do not fund another hardening round

**Source:** Mason's in-chat decision on 2026-09-01 ("cap it"), after he asked for at least two more
adversarial rounds on PR #449 and both rounds found real bypasses.

**The decision.** `.claude/hooks/actor-binding-check.mjs` is a **speed bump, not a boundary**. It stays
in place and stays maintained for ordinary spellings, but it is no longer treated as a control that
can be driven to zero findings. Do not open a round 4 of pattern-by-pattern hardening. The load-bearing
protections against actor forgery are, in order: the **post-apply sweep predicates**
(`scripts/db-invariant-sweeps/predicates/actor-forgery.sql` and `-fin-audit.sql`, which run against the
live catalog), the **exact-SHA Codex proof** on migration diffs, and the **CodeRabbit final review**.

**Why — the evidence, not a preference.** Two independent agents ran two rounds on 2026-08-31/09-01 and
closed **19 laundering channels**, each reproduced by running the real hook and each fix mutation-tested.
Round 1 closed 12, then probed its own repair and found 4 more — one it had introduced with its own
fix. Round 2 probed round 1's repair with 87 payloads and found 7 more across 4 previously-unseen root
causes. The finding-count on the PR went from 10 open, through two rounds of genuine work, to **23 open**
(16 of them dated 2026-09-01, i.e. new objections to the fixes themselves). It goes backwards while
genuinely improving.

**The root cause is a tool mismatch, and one finding proves it.** PostgreSQL needs no whitespace before a
quoted identifier, so `CREATE OR REPLACE FUNCTION"public"."f"(` is valid SQL — and the guard never matched
it, meaning a ~3,000-line security check **never ran on that routine at all**. That single lexical fact
punched holes in **eight independent regexes written across three careful passes**. Nobody missed it eight
times through inattention; a regex encodes a guess about tokenization, and when the guess is wrong in one
place it is wrong everywhere. A second root cause is structural rather than lexical: the guard proves a
**name**, and a PL/pgSQL parameter is an ordinary local, so `p_performed_by := p_target_id;` after a
passing check re-forges the actor. Nine spellings of that were found.

**Residual risk, stated plainly — and it is NOT uniform.** Three different residuals remain, with different
compensating controls, and conflating them would overstate the defence:

1. **Lexical bypasses** (the quoted-identifier gap and other novel spellings). These evade the *write-time*
   hook only. Because such a routine carries no binding check at all, its source contains no `ACTOR_MISMATCH`
   token, so the post-apply sweep predicates do still consider it — and they fire when the actor parameter is
   COALESCEd, compared against `auth.uid()`, mentioned near role text, or written into `financial_audit_log`
   within the same statement. The controls that ALWAYS apply here are the Codex proof and the CodeRabbit
   review; the sweep is a **partial, conditional** third — it fires only on those specific sinks, so a
   lexical bypass that routes the parameter to any other write target clears it without trying. Capping the
   hook does not remove the Codex proof or the CodeRabbit review, but do not state the residual as
   "an attacker must clear all three" — that is true only for the subset of shapes the predicates' sinks
   happen to cover, and asserting it flatly is the same overclaim this entry exists to remove.
2. **Re-binding and laundering bypasses** — `p_performed_by := p_target_id;` after a passing check,
   `EXECUTE … USING`, `INSERT … RETURNING … INTO`, and temp-table round trips. **The post-apply sweeps do NOT
   cover these, and it is not a near miss.** Both predicates select only rows where
   `prosrc !~* 'ACTOR_MISMATCH'`, so a routine that performs a legitimate-looking binding check and *then*
   re-assigns the parameter is excluded from both sweeps outright — the very presence of the check it
   defeated is what hides it. A temp-table round trip evades them for a second, independent reason:
   `actor-forgery.sql` requires the parameter to appear near `coalesce`/`auth.uid`/role text, and
   `actor-forgery-fin-audit.sql` requires it to appear after `financial_audit_log` **before the next
   semicolon**, so stashing the parameter in a temp table in one statement and inserting it into the audit
   log in another satisfies neither. Only the Codex proof and the CodeRabbit review stand here.
3. **The naming-scope gap** — actor-shaped parameters that do not match `^p_\w*by$|^p_actor|^p_user`, e.g.
   `p_target_id` or `p_acting_user_id`. **The live sweep predicates share this exact name pattern, so the
   sweep does NOT cover this path either.** Do not claim the sweep as the compensating control for it. The
   only things standing here are the Codex proof and the CodeRabbit review on the migration diff. Closing it
   needs real dataflow over write targets — analysis of which values reach an actor column — not another
   pattern, and it would have to change the hook and both predicates together.

Note on (2): the incidental write-time coverage of `EXECUTE … USING` / `INSERT … RETURNING … INTO` — an
unconditional `hasMutation` trigger rather than modelled taint — lives in **parked PR #449, not in the hook
that is running**. The active `.claude/hooks/actor-binding-check.mjs` contains no such trigger (PR #449's
hardened rewrite is the much larger version referenced above), so today these forms are not caught at write
time at all. Do not credit the running guard with them until #449 lands. [Update 2026-09-26: PR #449
was closed unmerged on 2026-09-12, so none of its fixes are on `main` and "until #449 lands" is no
longer a pending path.]

Note on the tool path, which is wider than any residual listed above: the guard is registered under the
matcher `"Write|Edit|MultiEdit"` in **both** `.claude/settings.json` and `.codex/hooks.json`, so a migration
created through Bash or PowerShell — `cat`, `tee`, a redirect, a generator script — is never presented to
it, and `bash-safety.mjs` blocks only *modification* of an existing file under `supabase/migrations/`, not
*creation* of a new one. Ordinary SQL bypasses the guard on tool choice alone. This is not a residual of the
analysis; it is the analysis never running. The post-apply sweeps are unaffected — they read the live
catalog and do not care which tool wrote the file. Any claim that this guard covers "every ordinary
spelling" must be scoped to hooked `Write`/`Edit`/`MultiEdit` calls.

Note on cross-routine delegation: a `SECURITY DEFINER` wrapper that accepts an actor parameter and
delegates the write to a helper is allowed at write time — the guard only proceeds when the routine's own
body holds a literal `INSERT INTO` / `UPDATE` (matched with a trailing space) / `DELETE FROM` — and it is **not** covered by the sweeps
either, because the wrapper carries neither predicate's cue in its own `prosrc` and a private helper fails
the `has_function_privilege('authenticated', ...)` candidacy test. There is no fail-closed callable rule in
the running hook; that belongs to parked PR #449 [Update 2026-09-26: closed unmerged 2026-09-12].

Note on the write path itself, updated 2026-09-03: `Write` carries the full file; `Edit` and `MultiEdit`
carry fragments. The hook now reconstructs the full post-edit file with `edit-splice-lib.mjs` before running
its unchanged actor-pattern analysis. Before this maintenance, an ordinary incremental Edit that inserted
an unsafe write inside an existing function carried no function header, parameter list, or `SECURITY
DEFINER` attribute in the analyzed fragment and was allowed. That fragment-plumbing gap is closed for the
supported Edit/MultiEdit paths; the lexical, rebinding, naming, delegation, and non-hooked-tool gaps remain.

**2026-09-03 narrow maintenance update.** Mason prioritized the combined #575/#336 close-out after the
PR-comment audit. The ordinary Edit plumbing gap above is now closed by reconstructing the full post-edit
file with the repository's existing `edit-splice-lib.mjs`, including CRLF and MultiEdit regression proof.
Both hook manifests now route `MultiEdit`, and a routing-level test proves that the real Claude and Codex
MultiEdit paths reach `actor-binding-check.mjs` rather than only exercising the script directly.
No actor-name, SQL-token, rebinding, delegation, or dataflow pattern was added. The capped best-effort
status and the prohibition on another pattern-hardening round remain unchanged.

**If this is ever revisited, rebuild rather than re-harden.** The only approach that removes the whole
category is parsing with PostgreSQL's own grammar (`libpg_query`), which eliminates "spellings" entirely and
turns the re-binding hole into a real assignment-target check. That is a scoped project with a dependency
and a rewrite — not another round. It does **not** solve the naming-scope limit, which needs real dataflow.

**Operative rules.**
- Do not open another pattern-hardening round on this guard; cite this entry and close the request.
- Do not describe this guard as preventing actor forgery. It reduces it. Say so in any doc that mentions it.
- Do not cite the post-apply sweeps as the compensating control for the re-binding, laundering or
  naming-scope residuals. They cover the lexical residual only, and only at the sinks they key on.
- Before starting related work, check for stranded parallel attempts — a third, unpushed regex attempt
  (`codex/actor-binding-guard-recut-20260831`, local only, no PR) duplicated one of PR #449's fixes.
- PR #449's fixes are **unmerged work, not abandoned** [Update 2026-09-26: #449 was closed unmerged on
  2026-09-12, so its 19 closed bypasses are not on `main`]. Reviving them means a new PR, worth landing
  after one clean review round on a fresh review budget; that is an improvement to a capped control, not
  a resumption of the hardening programme.

**A generalisable lesson recorded here because it recurred seven times in ~24 hours.** Every one of those
seven guard comments asserted a safety property its code did not have, and **every one overclaimed** — none
understated. Three were in this file alone, including *"Non-mutating functions are never flagged"*, which a
test in the same file already disproved. The ratchet worth building: **for each guard, assert that its
refusal text and header comments do not claim a property the test suite has not demonstrated.** When the
author of a guard cannot correctly state what it does, that is the system reporting that it exceeded the
complexity a reader can hold.

## 2026-08-31 — `core.hooksPath` points at the tracked `.husky`, never husky's generated `.husky/_`

**Source:** Mason's in-chat approval on 2026-08-31 ("ok fix it") after the harness review found the
commit and push guards were not running in fourteen of forty-four registered worktrees.

**Decision.** The repository-wide `core.hooksPath` is the tracked `.husky` directory. Per-worktree
overrides are not used. `package.json`'s `prepare` script sets that value instead of invoking
`husky`, which re-set the broken one on every `npm install`.

**Why.** husky writes `core.hooksPath=.husky/_`, and `.husky/_` is generated during `npm install`
and gitignored. A worktree created without an install in it therefore resolved the setting to a
directory that was not there — and **git skips a missing hook silently**, so `git commit` and
`git push` looked entirely normal while running no guard. Eight worktrees were in that state and
six more carried hand-set absolute overrides aimed at other checkouts, including an abandoned one,
so those ran a different branch's guard code. A relative value resolves against each worktree's own
root, which is also the correct semantics: a branch that edits a guard is tested by the guard it
edited. The tracked hooks are plain shell and never sourced husky, so no husky runtime is needed.

**Proof.** Reproduced in a throwaway worktree created the ordinary way: `git hook run pre-commit`
reported `cannot find a hook named pre-commit` before the change and ran the ledger and containment
guards over 2,892 paths after it. Fleet re-scanned: 44 of 44 worktrees resolve to a real
`pre-commit`. `npm run prepare` verified to repair a deliberately broken value.

**Caught by the gate, not by the author.** The first candidate pointed `core.hooksPath` at `.husky`
while `.husky/pre-commit` and `.husky/pre-push` were committed `100644` — only `commit-msg` carried
`100755`. Git silently ignores a non-executable hook on POSIX, so that change would have removed
every commit and push guard on Linux and macOS: the exact bug it set out to fix, inverted, and
invisible from Windows where there is no executable bit. `gpt-5.6-sol` found it from the tree
manifest. Both hooks are now committed `100755`, and `agent-health-check.test.mjs` asserts the mode
git records for the repository's own hooks — the fixtures chmod theirs, which is precisely what hid
the real condition.

**Round 3, and the reason the check is an allowlist.** CodeRabbit's second pass showed containment
was the wrong shape entirely: linked worktrees live UNDER the main checkout
(`.claude/worktrees/<name>`), so an absolute `core.hooksPath` into another worktree's `.husky` is
*contained* by the root and passed — while git ran that other branch's guards. Any in-worktree
directory holding two executable files passed for the same reason. The check now requires the
configured path to resolve to **exactly this worktree's own `.husky`**; everything else fails closed,
so an unanticipated spelling is a false alarm rather than a hole — the
`pin-the-region-don't-enumerate-the-cheats` shape. The expected path canonicalizes the root but keeps
`.husky` literal, because canonicalizing both sides would make a `.husky` that is *itself* a link
into another checkout compare equal to itself. Also: `install-git-hooks.mjs` no longer swallows every
error from clearing the worktree override — only "nothing to clear" (exit 5) and "no worktree scope
exists" are silent; a real failure warns, because a surviving override outranks the shared value.

**Two more found by CodeRabbit, both real.** (1) A per-worktree `core.hooksPath` **outranks** the
shared local value, so a `prepare` that only wrote the shared value left a stale foreign override
effective — `npm install` would report success while repairing nothing. `prepare` is now
`scripts/install-git-hooks.mjs`, which clears the worktree scope first, then sets the shared value;
proven by pointing this worktree at the abandoned PR #432 checkout and watching `npm run prepare`
clear it. (2) Containment was checked lexically, but git executes the **target** of a symlink, so a
`.husky` linked into another checkout passed as in-worktree. Paths are now canonicalized with
`realpathSync` before the containment test, and both the directory and each hook are checked.

**Operative rule.** Any file under `.husky/` that git is meant to execute is committed `100755`
(`git update-index --chmod=+x`), never `100644`. Never point `core.hooksPath` at a generated or
ignored directory, and never set it per-worktree. `npm run agent-health` reports `Git hooks installed` and fails when the path is
unset, missing `pre-commit`/`pre-push`, resolving outside the worktree, or — on POSIX — holding a
hook without the executable bit, which git skips just as silently. That check is the tripwire, not
this entry. This supersedes the 2026-08-25 incident entry below, which repointed one
worktree to `.husky/_` — the right target, wrongly identified.

**Knock-on.** The parked `core.hooksPath` hole in `EXECUTABLE_TRANSPORT_KEYS`
(`KNOWN_ISSUES.md`, "Third instance") gets easier, not harder: the legitimate value is now a
committed, tracked path rather than a gitignored generated one, which is a cleaner approved value
for the closed-allowlist shape that entry needs. Still parked; nothing was changed there.

## 2026-08-31 — Model Tuning guidance covers the whole Claude 5 family

**Source:** Mason's in-chat request on 2026-08-31 to tune both CLAUDE.md files for effectiveness;
Codex PR #528 review finding that this log still scoped the tuning decision to Opus 5.

**Decision.** The Model Tuning guidance now kept in `docs/reference/claude-model-tuning.md` and originally added to `CLAUDE.md` by the 2026-07-25 entry applies to the
whole Claude 5 family — Opus 5 and Fable 5 — not only Opus 5. The 2026-07-25 calibration
(`<tone_preference>` [Update 2026-09-26: that literal wrapper was retired by the 2026-09-04 entry; its
behavior lives in `AGENTS.md` Owner Communication], deliverable-length rule, subagent budget, self-verification carve-out,
uncapped review prompts with the settled overnight-sweep exception, and the effort ladder) carries
over to Fable 5 unchanged. The carry-over is provisional — the 2026-07-25 review measured Opus 5
only — but binding until a newer harness review supersedes it.

**Operative rule.** A Fable 5 session follows the model-tuning rules exactly as an Opus 5 session
would; do not treat the section as Opus-only or relitigate its scope. Every settled exception and
the pending effort sweep from the 2026-07-25 entry remain in force. This supersedes only the
model-scope wording of the 2026-07-25 entry; its substance is unchanged.

## 2026-09-01 — split the return-credit landing: docs now, migration-gate hardening separately

**Decision:** Mason directed that the documentation corrections for the applied return-credit chain
land on their own, and that the `scripts/write-apply-proofs.mjs` evidence-bundle hardening be carried
in a separate change.
**Why:** The repository was actively telling every session that the six migrations were unapplied,
including the per-migration ledger rows a session reads to decide what is pending. That correction is
urgent and low-risk. The gate hardening had produced two successive rounds of real exact-head review
findings and was starting to reach into the apply guard itself; holding the corrections behind it was
the worse trade.
**What this forbids/implies:** Do not treat the parked gate work as abandoned or as already landed.
Its working state is on branch `claude/return-credit-chain-applied-2026-09-01`, with two known open
findings from the 2026-09-01 exact-head review: caller discovery misses unqualified calls (proven by
`PERFORM void_invoice(...)` inside `batch_void_invoices`), and `evidenceHash` is written into the
proof but never enforced by `migration-apply-lib.mjs`, so a stale proof survives an evidence change.
The second is the sharper one — a recorded-but-unenforced hash implies protection that does not
exist, and should be either enforced or removed rather than left as-is. A live read on 2026-09-01
confirmed the incomplete caller evidence caused no production damage.

## 2026-09-01 — reopen and complete the six-file return-credit rollout (supersedes 2026-08-31)

**Decision:** Mason reopened the deferred rollout in-chat and authorized applying all six migrations
`20260827041000` through `20260827041500` to production. All six were applied in order on 2026-09-01
and verified live. This supersedes the 2026-08-31 deferral entry below, which is now closed.
**Why:** The chain repairs a real return-credit COGS defect. Production has never issued a return
credit (zero credited returns, zero credit memos), so the fix landed before the defect could produce a
wrong number, and the issuance freeze the chain installs had no practical customer impact.
**What this forbids/implies:** The 2026-08-31 "do not apply" instruction is spent — do NOT treat this
chain as pending, and do not re-apply or restamp it. Each apply carried a full migration-apply-guard
proof (both reviewer charters CLEAN from `gpt-5.6-sol`/high) and independent read-only live
verification. Nine gate refusals occurred across the run; every one was a gap in the reviewer evidence
bundle, none was a defect in a migration, and no verdict was overridden. The cutover barrier is
removed. The rejected `20260827223000` ledger-order trigger was never part of this chain and stays
unapplied. Live ledger and per-migration versions: `docs/reference/migration-history.md`.

**Provenance note:** the 2026-08-31 entry below was authored by a Codex session and attributed to
Mason; on 2026-09-01 Mason said the deferral was not his ("i dont think its mine"). It is retained
unaltered as a record of what the repository claimed, not as a decision he made.

## 2026-08-31 — defer the six-file return-credit migration rollout (SUPERSEDED 2026-09-01; attribution disputed)

**Decision:** Keep migrations `20260827041000` through `20260827041500` unapplied for now. Their
reviewed source files remain unchanged under `supabase/migrations/`, but Mason is not authorizing
or requesting a production rollout in this session.
**Why:** Preserve the reviewed repository artifacts while making the production boundary explicit.
**What this forbids/implies:** Repository merge is not a database apply. A future rollout requires
fresh authorization and the migration safety gates in force at that time. If a newer migration has
overtaken this chain's timestamps, restamp all six above the current high-water, update every pinned
chain reference/hash, and re-review the restamped artifacts before a governed push/apply in order.
The rejected `20260827223000` ledger-order trigger is not part of this queue.

## 2026-08-31 — retire the production migration approval gate; the worktree guard carve-out stays closed

**Source:** Mason's in-chat decision on 2026-08-31 after a harness review he requested ("we were
overbuilt and it killed productivity"), cross-checked by two adversarial Opus passes and a
`gpt-5.6-sol` high-effort plan review (verdict PROCEED WITH CHANGES).

**Decision.** Delete PR #514's production-migration automation — both workflows, the batch builder and
its test, the review verifier, the review lib, the environment assertion, and `production-main-freeze.mjs`
— plus the unconditional `ci.yml` step that invoked the deleted test. Keep the runbook with a RETIRED
banner, and keep #514's general migration-apply content binding and SQL parser hardening.

**Also decided (same conversation): the global ledger-order trigger is REJECTED, not deferred.**
`20260827223000_enforce_global_migration_ledger_order.sql` was never applied and is now parked at
`scripts/.staging-migrations/…​.sql.REJECTED`, outside `supabase/migrations/`, with its standalone
prover deleted. It is `ENABLE ALWAYS` on every `BEFORE INSERT`, and the live ledger holds **89 rows**
whose effective stamp is at or below the running maximum of earlier-versioned rows — so a `COPY`-based
disaster-recovery restore would abort partway through, discovered only when a restore is actually
needed. It also drops the `-- ordering-guard: intentional-replay <reason>` escape hatch that
`.claude/hooks/migration-ordering-lib.mjs` honours, and rejects all 626 legacy slug-only ledger names.
The client-side preflight already enforces forward-only ordering, keeps an escape hatch, and cannot
brick a restore. Reconsider only with a tested replay/restore escape hatch, a successful
disposable-restore proof with the trigger installed, and evidence of a real cross-client ordering
failure the preflight cannot prevent.

**Why.** The gate could never run: the `production-database` environment was never created, both
workflows had zero runs, the mandatory boundary canary was never performed, and `auditedDdlAdmission()`
admitted only `COMMENT ON`. Measured, PR #512 removed ~2,788 lines and PR #514 added ~2,696 back three
days later, so the "simplification" netted about 92 lines. #514 also did not satisfy the 2026-08-27
rule below (no named reproducible recurrence, no measured false-positive budget, nothing removed);
the review found it had been read as applying only to hooks, not to a GitHub workflow.

**What this forbids/implies.** The 2026-08-27 consolidation rule binds regardless of *where* a new
control lives — hook, workflow, script, or migration. "It is not a hook" is not an exemption. A control
that has never executed is not a safe first increment; it is abandoned scaffolding, and keeping unused
executable code because it was expensive to write is the overbuild pattern itself.

**Explicitly NOT changed, and still settled: do not attempt the `.claude/worktrees` guard carve-out.**
`review-proof-guard.mjs` denies most ordinary commands run inside a `.claude/worktrees/*` worktree
(measured 2026-08-31: 0 of 10 ordinary commands allowed). Claude Code hardcodes that worktree location,
so relocation is not available for tool-created worktrees. The text-stripping fix remains DO-NOT-ATTEMPT
per `KNOWN_ISSUES.md` — re-derived independently on 2026-08-31 and tested against the pinned cases
before implementation: **it opened 10 of 17**, including `rm -rf .claude/worktrees/wt-a/` → `rm -rf` and
`find .claude/worktrees/wt-a/. -delete` → `find . -delete`. A purpose-built 32/32-green attack suite did
not contain the pinned cases and would have shown green — the documented failure mode exactly. Seed any
future guard work from the guard's own `.test.mjs` pinned cases. **Workaround, use this:** never name the
worktree path in a destructive shell command; rely on the session cwd and relative paths.

**Deferred, not abandoned.** `bash-safety-lib.mjs`'s interpreter/stdin opacity block (denies `xargs`
pipes, `node -e`, `bash -c`, `python3 -c`, heredocs, and `node -v`, all reporting a misleading
"maintenance producer" message) is the larger remaining productivity cost. Evidence says it is
ineffective — it blocks *reading* the file it protects while `node runner.mjs` / `npm run x` / `make x`
execute it freely. It is coupled to the blob-pinned maintenance producer, so it is the next
harness-focused task after this one, not a backlog item. [Update 2026-09-26: done — the ~350-line
opaque-invocation classifier was removed on 2026-09-05, when the producer was retired; only a by-name
producer denial and a rule for script paths that cannot be read from the command text remain (see the header of
`.claude/hooks/bash-safety-lib.mjs`).]

## 2026-08-30 — A default-branch label gate posts the final CodeRabbit command once

**Decision:** After the frozen candidate is current, green, and separately reviewed, the landing
owner applies `ready-for-coderabbit`; a default-branch workflow validates that exact PR head and
posts exactly `@coderabbitai review` once with a hidden SHA marker. The generic Actions-authored
marker prevents duplicate requests but is not a separate security identity. Before merge, its SHA,
CodeRabbit's authenticated approval `commit_id`, and the live PR head must be identical.
[Update 2026-09-27: the approval half was dropped on 2026-09-02 and restored on 2026-09-26 — the
merge gates again require CodeRabbit's APPROVED verdict on the exact head (2026-09-26
autonomous-landing entry), and the `protect-main` ruleset again requires one current approving
review. The label workflow (`.github/workflows/coderabbit-final-review.yml`) still posts the review
request.]
**Why:** Manual comment posting was easy to forget or repeat, while automatic PR/push reviews spent
the shared budget before changes were deployable.
**What this forbids/implies:** Do not post the normal command by hand. New commits and reopened/draft
state, base drift, close/reopen, auto-merge changes, or requested-marker removal reset both labels;
a failed gate posts nothing, and duplicate events cannot post a second request. Manual re-arming is reserved for a confirmed
automation or CodeRabbit delivery failure.
The two introducing PRs are one-time bootstrap exceptions because `pull_request_target` runs only
workflow code already on `main`; they receive one manual command after their heads are frozen/green.

## 2026-08-28 — CodeRabbit reviews only frozen release candidates

**Source:** Mason's in-chat decision on 2026-08-28 after the shared CodeRabbit budget was consumed
by automatic reviews during active Codex/Claude implementation.

**Decision.** Disable automatic and automatic-incremental CodeRabbit reviews in both CRX Manager
and FarmRx. Opening a PR and pushing work-in-progress commits must not spend a review. Once the
implementation is usable and deployable, the branch is current, required checks are green, the
candidate commit is frozen, and the separate Codex review is clean, the landing owner records the
head SHA and posts exactly `@coderabbitai review`. CodeRabbit documents that this manual incremental
command remains available when automatic review is disabled.

**Operative rule.** CodeRabbit is the last broad outside review, not a concurrent implementation
reviewer. Read and resolve its findings, then merge with
`--match-head-commit <reviewed-head-sha>`. Mason explicitly approved the corresponding GitHub
protection change for both repositories: require one approval, dismiss stale approvals after a new
commit, require approval from someone other than the last pusher, and enforce the rule for
administrators. CodeRabbit's formal approval is the normal merge-unlock path; existing build and
deployment checks remain separate. [Update 2026-09-26: that protection change was undone —
administrator enforcement was turned off on 2026-09-01 and the required review was removed on
2026-09-02 (see those entries). Since the 2026-09-26 autonomous-landing entry, approval is required
again: the merge gates require CodeRabbit's APPROVED verdict on the exact head, the `protect-main`
ruleset requires one current approving review, the required checks must pass, and an unresolved
`CHANGES_REQUESTED` still blocks. Administrator enforcement stays off.] If a finding or base update creates a new commit, restart checks
and request one follow-up incremental review of that corrected candidate. Do not use
`@coderabbitai resume`, which restarts automatic review, and use `@coderabbitai full review` only
when a complete reread is deliberately justified. This decision supersedes the automatic-review
and two-commit throttle portions of the 2026-07-17 and 2026-08-24 entries; their review-quality,
path-selection, and final-head safety rules remain active.

## 2026-08-27 — Codex live migrations use a protected GitHub approval environment

**SUPERSEDED 2026-08-31 — this approval environment and its workflows never ran and were deleted
(PR #525);
there is no GitHub dispatch path for migrations. See the 2026-08-31 "retire the production
migration approval gate" entry above, and `AGENTS.md` for the current live-migration approval
rule.**

**Source:** Mason's in-chat request to build a safe Codex migration approval gate on 2026-08-27.

**Decision.** Codex prepares one exact main-branch migration for Mason to dispatch through the
GitHub `production-database` environment. GitHub, not the local agent shell, holds the Supabase credential.
The environment requires Mason's account, disallows administrator bypass, and binds current main,
the exact reviewed PR head plus CodeRabbit's authenticated exact-commit approval, filename, and SQL SHA-256. The local Codex GitHub
credential is a fine-grained token with Actions and Deployments read-only; only Mason's website
session can dispatch the reviewed artifact and approve release.

**Why.** Codex hooks cannot safely return an approval prompt from PreToolUse: the current runtime
does not support that decision and continues the tool call after reporting the hook failure.
UserPromptSubmit exposes prompt text but no positive proof that it was authored by Mason, and local
hooks or command matching are not a credential boundary. If the local bridge can reach Supabase,
the same agent shell can reach it by another spelling. A protected CI environment keeps production
credentials outside the agent's local capability set.

**Operative rule.** The workflow remains unusable unless its GitHub environment requires only Mason,
prevents administrator bypass, accepts protected branches only, and carries its two production
database secrets plus the environment-only branch-freeze credential. Codex may read a pending run
but its machine token must not have Actions write, Deployments write, or Administration write.
After Mason's approval, the workflow creates a no-bypass ruleset that freezes `main` at the verified
commit through the database transaction; the separate freeze token has Contents read only and is
available only to the in-repository acquire, verify, and cleanup helper steps. Codex cannot retrieve
that environment secret. A failed cleanup leaves `main` frozen for manual inspection rather than
reopening the cross-system merge race. Mason's manual dispatch is the human release attestation;
the workflow independently reads
the latest exact-head `coderabbitai[bot]` review and requires `APPROVED`. Caller-supplied review text,
hashes, or artifacts are never accepted. The local Sol/high proof remains the separate pre-push gate. The workflow locks
the live ledger inside the same transaction, applies only transaction-compatible SQL, refuses stale timestamp aliases and exact-content replay, writes and verifies the
content-bound ledger row, then commits. Credential-bearing actions use full commit pins and the
installed Supabase CLI version is verified. No prompt-text approval token is part of this gate.

## 2026-08-27 — preserve CRX safety rules while collapsing harness machinery

**Decision:** Pause the recurring gauntlet, retune it to monthly/on-demand read-only review, retire
Patrol, and consolidate prompt/post hook process launches plus Codex matcher scope without changing
business safety rules or GitHub branch protection.
**Why:** The audit found necessary safety invariants were being reimplemented and rerun through too
many independent processes, while the audit policy itself rewarded creating more maintenance work.
**What this forbids/implies:** A new hook needs a named reproducible BLOCKER/HIGH recurrence, a
measured false-positive budget, and removal or consolidation of an existing mechanism; keep the
underlying business invariant and prefer an owning regression test or existing static check.

## 2026-08-26 — ordinary documentation gets a trusted fast CI lane; uncertainty still runs everything

**Source:** Mason's in-chat approval on 2026-08-26 after the containment scanner performance pass
showed that a documentation-only merge still consumed about nine minutes of full CI.

**Decision.** Add a narrow documentation-only route inside the existing required CI workflow. The
workflow itself still runs, Phase 3C containment still runs first, SQL Migration Validation still
runs its complete audit, and both required contexts still execute. Only the expensive application
steps (dependency audit, lint, typecheck, guard/application tests, coverage, and build) plus the
separate Windows containment regression job may be omitted after an exact trusted-base classifier
proves every changed path is an ordinary Markdown record.

The allowlist is intentionally small: only root `README.md`, `docs/CHANGELOG.md`, and correctly
named and valid new records below `docs/changelog.d/`. Changelog records are validated from the candidate blob with the trusted
base's shared entry rules; the folder README, malformed names, impossible dates, or invalid content
do not earn the fast route. There is no directory-wide documentation prefix. In particular,
`docs/archive/`, `docs/audits/`, `docs/build-loops/`, `docs/handoffs/`, `docs/loops/`, and
`docs/plans/` always run complete CI because the repository already records that those locations
contain or feed agent instructions. Agent-consumed manual synthesis such as
`docs/manual/KNOWN_ISSUES.md` also remains full CI. Everything else runs complete CI. This is stricter than the
exclusion floor recorded in the 2026-08-25 harness decision: agent instructions,
manual workflow/reference sources, generated maps, hidden control directories, workflow files,
hooks, configuration, dependencies, scripts, tests, source, migrations, unknown paths, mixed diffs,
non-regular Git entries, malformed history, and empty ranges all resolve to complete CI.
Reserved agent-instruction basename families (`AGENTS.md` / `AGENTS.*.md`, `CLAUDE.md` /
`CLAUDE.*.md`, `GEMINI.md`, `SKILL.md`, and `copilot-instructions.md`)
and control-directory segments (`.agents`, `.claude`, `.codex`, `.github`, and `.husky`) are rejected
case-insensitively at every depth, including below an otherwise ordinary documentation folder.

**Trust boundary.** For a pull request or push whose comparison base already contains the
classifier, CI executes that exact base blob from a detached trusted worktree against the candidate
history. A candidate that edits the classifier cannot use its edited bytes to classify itself. The
introducing PR, first merge push, missing classifier, malformed event, or classifier failure forces
the full lane. Required dependent jobs use `always()` and explicitly turn a failed containment,
classifier, or SQL prerequisite into red; they are never conditionally skipped into an accepted
success.

**Event rule retained.** `pull_request.edited` remains enabled because a base-branch retarget must
rerun proof. Same-PR concurrency still cancels only superseded in-progress PR work, while `main`
pushes retain unique groups. This pass reduces repeated documentation work through the fast route;
it does not create a metadata-only success that could overwrite a failed exact-SHA code check.

**Operative rule.** Additions to the fast allowlist require a new decision, a real timing benefit,
both-direction path tests, and proof that the path cannot affect runtime, build inputs, agent/harness
behavior, generated truth, deployment, or database state. Ambiguity runs everything.

## 2026-08-26 — CORRECTION: a closed allowlist only closes what is inside it

**This amends the 2026-08-25 entry immediately below**, which claimed pinning the guarded region
"closes every form at once, including ones nobody has thought of." That was overstated and CodeRabbit
round 5 disproved it on live PostgreSQL.

**What was wrong.** The allowlist began at the `v_version_id := nullif(v_result->>'version_id', ...)`
assignment. The interval *between* `_create_quote_version_owner_impl` returning and that assignment
was not covered by anything. A re-emission could put

```text
v_result := jsonb_build_object('status','created','version_id', <legacy id>);
```

in that gap, and the sole-owner-call check, the ordering check, the region fingerprint and the exact
marker-`UPDATE` check **all still passed** — the wrapper would stamp an arbitrary pre-boundary
snapshot as trusted. Verified: that body passed the round-4 guard.

**The fix.** The region now starts at the owner call itself, leaving no unguarded interval between
the writer and the marker. It also pins the owner call's **arguments**, which nothing had checked —
a re-emission passing `NULL` for `p_idempotency_key` is now rejected too.

**Operative rule, restated correctly.** A closed allowlist is only as good as its boundaries.
"Nothing unexpected can appear here" is worth nothing if the interesting statement can sit just
outside the region. When pinning a region, the first question is not *what does it contain* but
*where does the trusted chain actually begin* — and the answer is the first statement whose result
the rest of the region depends on, not the first statement that mentions the variable you care about.

**Process note.** This was the third consecutive round in which a fix to this predicate was itself
found defective (round 3's arity bug, round 4's blocklist, round 5's mis-anchored allowlist). Each
fix was verified against live PostgreSQL and each verification tested the thing that had just been
changed rather than the property the guard is supposed to have. A both-ways proof is necessary and
was not sufficient; the missing step each time was asking which inputs the proof did **not** cover.

## 2026-08-25 — Guard regions are closed allowlists, not blocklists of spellings

**Decision.** When a SQL invariant sweep needs to prove that nothing unexpected happens between two
points in a function body, pin the whole region to its exact reviewed text (whitespace-normalized)
rather than counting the ways it could be subverted.

**Why.** PR #401's `quote-versions-rpc-owned.sql` predicate reached four review rounds on the same
few lines. Round 3 found that the region between the anchor assignment and the trust-marker `UPDATE`
could be subverted by reassigning `v_version_id` or `v_result`, and was fixed by counting
`v_version_id :=` and `v_result :=` inside the region. Round 4 then found `SELECT ... INTO
v_version_id`, which that count does not see. PL/pgSQL has at least five assignment forms
(`:=`, `SELECT ... INTO`, `EXECUTE ... INTO`, `... RETURNING ... INTO`, `GET DIAGNOSTICS ... =`), so
a blocklist closes one spelling per review round and never terminates. A closed allowlist —
"this region must be exactly this text" — closes every form at once, including forms nobody has
enumerated, and it cannot be defeated by a spelling the reviewer did not think of.

**Cost, accepted deliberately.** The pin is brittle by design: any legitimate re-emission that
changes the region must update the literal. That is the review trigger the sweep exists to create,
and the restore-side contract in the same file already uses the same technique (a prefix length plus
an md5 digest).

**Operative rule.** A guard that enumerates forbidden forms is a guard that will be reopened. Where
the protected region is small and fixed, pin the region. Where it is not, say so explicitly rather
than shipping a blocklist that reads like a proof.

**Two mechanics worth keeping.** Collapse whitespace *before* trimming — `btrim()` first leaves the
region's trailing newline to collapse into a single space, and the real body then fails its own
guard; this was caught only by executing the expression against live PostgreSQL 17.6, not by review.
And the test must tie the migration to the predicate: assert that the shipped function body
normalizes to the pinned literal, not merely that the predicate contains it. A `toContain()` on the
predicate alone pins a string while the function drifts away from it.
---

## 2026-08-25 — `regexp_count(text, text, 'i')` does not exist; it crashes the sweep it guards

**Found:** 2026-08-25, while closing CodeRabbit's round-3 findings on PR #401.

**The bug.** Every `regexp_count` call added to
`scripts/db-invariant-sweeps/predicates/quote-versions-rpc-owned.sql` passed the case-insensitive
flag as the **third** argument: `regexp_count(p.prosrc, '<pattern>', 'i')`. PostgreSQL's third
parameter is a **start position (integer)**, and the flags string is the **fourth**. The three-argument
form with a text flag has no matching overload, so every one of those calls raises

```text
ERROR: 22P02: invalid input syntax for type integer: "i"
```

Confirmed by executing the file's own expression against live PostgreSQL 17.6. Ten call sites were
affected. The correct form is `regexp_count(src, pattern, 1, 'i')`.

**Why it matters more than a typo.** This predicate is a standing security sweep: it is what
detects a second authoritative writer to `quote_versions`, whose `snapshot_data` is an authoritative
cost basis. A crashing predicate does not report "clean" — it reports nothing at all, and whether
that is treated as a pass depends entirely on how the sweep runner handles a failing statement. The
guard that was supposed to protect the trust marker could not execute.

**How it got in, and why neither reviewer caught it.**
- `origin/main`'s copy of this predicate contains **zero** `regexp_count` calls. Every one was
  introduced by PR #401 itself.
- The exact-SHA `gpt-5.6-sol` gate reviewed the diff and found a genuine concurrency defect, but it
  reasons about the code as text — it did not execute the SQL.
- CodeRabbit reviewed the same lines three times and its round-3 remediation **proposed adding
  another** `regexp_count(..., 'i')` call, reproducing the bug.
- `src/lib/quoteVersionWriteBoundary.test.ts` asserted `toContain(...)` on the literal broken
  string, so the test suite actively **pinned the defect in place** and went green on it.

**Operative lesson.** A static assertion that a SQL file *contains* a given string proves only that
the string is present, never that the SQL runs. Any predicate or guard expressed as SQL must be
**executed** against a real PostgreSQL — a `toContain` test is not a substitute, and a
diff-reading reviewer will not catch an argument-type error. Where a guard is meant to reject
something, prove it both ways: run it against the real body (expect pass) and against a mutated
body (expect reject). Both directions were verified here after the fix.

**Related open risk, unchanged by this entry:** the accepted cutover race recorded in the entry immediately below.

---

## 2026-08-25 — ACCEPTED RISK: the quote-version trust-marker cutover race stays open

**Source:** Mason's explicit in-chat decision, 2026-08-25, chosen from a plain-English trade-off
after both adversarial reviewers independently flagged the same defect on PR #401 head `9b2d86a5`.

**The finding, stated accurately.** Migration `20260826220000_quote_version_restore_trust_boundary`
adds `quote_versions.restore_trusted_at` (taking an ACCESS EXCLUSIVE lock) and re-emits the
create/restore functions **inside one transaction**. An invocation that has already entered an old
function body blocks on that lock and then resumes on its OLD body after the migration commits.
Both reviewers found this, from opposite ends:

- **Sol (exact-SHA gate, `CODEX_PROOF_VERDICT: BLOCKERS`, base `43e141a` head `9b2d86a`)** — the
  restore side. An in-flight restore finishes without `QUOTE_VERSION_LEGACY_UNTRUSTED` and can
  restore an untrusted legacy cost snapshot. This is the security-relevant direction.
- **CodeRabbit (CHANGES_REQUESTED, P2, same head commit)** — the create side. An in-flight creation
  finishes without the marker update, so a legitimately created version is written with
  `restore_trusted_at` NULL and is thereafter rejected as legacy-untrusted. This direction fails
  **closed** — it is a usability defect, not an exposure.

Sol's asked-for remediation was a drainable two-phase cutover.

**Decision.** The race is **accepted and recorded, not fixed.** The migration lands and applies as
a single transaction.

**Basis, measured live on 2026-08-25 immediately before the decision:**

| Fact | Value |
|---|---|
| Rows in `quote_versions` | 3, across 2 quotes |
| `restore_quote_version` invocations, ever | 0 |
| `create_quote_version` invocations, ever | 1 |

Exploiting or tripping this race requires a user to be mid-create or mid-restore at the instant the
migration commits. Restore has never been called in production. The remediation — a two-phase
cutover with a drain barrier — is new machinery on the money path, and guard changes in this
repository have historically needed 4–8 review rounds (#423 took 8; #432 stalled at 4 and was
closed). Mason judged that cost disproportionate to a race that needs a user who does not exist.

**Operative rule.** This acceptance is scoped to **this migration's apply window only**. It is not
a precedent for single-transaction cutovers generally, and it does not apply if the facts change.
**If `restore_quote_version` or `create_quote_version` ever comes into regular use, a re-emission of
either function must use a two-phase drainable cutover** — re-read the two counts above before
assuming this entry still holds. The one-time mitigation available at apply time is to apply during
a period of no user activity, which costs nothing and removes the window in practice.

**Not accepted, and fixed in the same PR.** The two lower-severity findings were real and cheap, so
they were corrected rather than accepted:

- `scripts/db-invariant-sweeps/predicates/quote-versions-rpc-owned.sql` proved the trust-marker
  `UPDATE` existed with the reviewed spelling but never that it ran **after** the owner-side writer.
  A re-emission could have selected an arbitrary legacy row into `v_version_id`, run that exact
  `UPDATE` first, and left the standing sweep green while blessing an untrusted snapshot. Now pinned
  positionally (owner impl call → `v_version_id` derived from its result → marker `UPDATE`), the
  same technique the restore-side contract already used. **Mutation-tested against live PostgreSQL
  17.6:** the real body returns true; the reordered attack body returns false.
- `scripts/smoke/smoke-quote-version-restore-trust.sql` selected its fixture on
  `quote_product_draws.quantity_drawn > 0`, which is not the predicate the restore path enforces.
  `_restore_quote_version_owner_impl` raises `QUOTE_RESTORE_BLOCKED_BY_DRAW` from an unfiltered
  `order_items → quote_items` join, so a quote whose draws were later cancelled or voided would be
  admitted by the fixture and then rejected by the guard, reporting `SMOKE_FAIL` on a correct
  migration. The fixture now mirrors the guard's own predicate.

**Why this entry exists rather than a clean gate verdict.** The Sol gate cannot return CLEAN on a
defect the owner has chosen to accept — no amount of re-running converges, because the finding is
correct and the code deliberately still contains it. Per the standing pattern for owner decisions
the adversarial gate cannot resolve, the decision is recorded here and the BLOCKERS verdict stands
on the record alongside it. Do not re-run the gate expecting a different answer, and do not edit the
migration to silence it.

---

## 2026-08-26 — Return credits belong to the current crop season

**Source:** Mason's in-chat decision while rebuilding PR #361.
**Decision:** A return credit uses the current Crop RX business season when it is issued; it does not
restate the customer year-end summary for the original sale season. The business date is explicitly
derived in `America/Chicago`, rather than inheriting the database session's UTC date at the season
boundary.
**Why:** Keeping the credit in the current season is simpler to explain and preserves previously
generated customer summaries.
**What this forbids/implies:** A late return can create negative product usage in the current
season even when the original purchase was in a prior season. That is an accepted reporting
tradeoff; company P&L and monthly reports likewise recognize the credit in its current period.

---

## 2026-08-26 — Ignored tool output is outside the local content-scan boundary until Git-visible

**Source:** Mason's requested narrow harness-efficiency pass, measured against the remaining
pre-push containment bottleneck after PR #484.

**Decision.** Descendants of the existing explicit top-level `TOOL_OWNED_IGNORED_PREFIXES` are
excluded from `git ls-files --others --ignored` enumeration. This is a source-boundary decision,
not a scanner exemption: no content bytes are opened for a file that is both ignored and confined
to one of those exact generated/dependency roots. If the same file becomes tracked, staged, or
force-added, the index and outgoing-history paths inspect it normally and block private markers or
uninspectable archives. Nested lookalikes such as `packages/worker/node_modules/` remain scanned,
as do exact root endpoint files such as a file literally named `dist`. Candidate scanning,
double-read change detection, missing-entry recovery, untrusted-remote fallback, and commit-range
coverage are unchanged.

**Why.** The installed-worktree baseline spent 405,535 of 434,901 ms rereading 48,006 ignored
paths, predominantly 47,989 dependency files; Git enumeration alone was under one second. The
same benchmark after the boundary change took 37,468 ms total and 220 ms in the worktree scan,
with 2,815 candidates instead of 50,802. The local disk scan is advisory; the durable push
boundary is Git-visible content plus the protected GitHub review/CI path. Reading hundreds of
megabytes that Git will not export consumed minutes without strengthening that boundary.

**Operative rule:** do not broaden these excludes by path segment, pattern inference, or dynamic
ignore rules. New roots require an explicit list change, a nested-lookalike test, proof that
force-add is denied, red/green mutation proof, and a retained same-worktree benchmark.

---

## 2026-08-25 — PR #432 closed unmerged; agent-self-protection work frozen; control-file edits move to `ask`

**Source:** Mason's in-chat decision, 2026-08-25, after a measured review of guardrail investment
and an independent `gpt-5.6-sol` high-effort second opinion. Closes the PR #432 repair loop
(rounds 1–4 plus the five-part split plan) permanently.

**Decisions.**

1. **PR #432 is closed unmerged and will not be split, rehabilitated, or cherry-picked.** A
   repo-wide symbol sweep against `origin/main` @ `0365cd8d` found that all five planned splits
   (A–E) target code that does not exist on `main`: `trustedGitHooksReason`, `gitExecutionReason`,
   `TRUSTED_MAIN_GIT_HOOK_BLOBS`, `protectedShellDestinationReason`,
   `SHELL_EXECUTORS_WITH_DEDICATED_GUARDS` and `auditedGitCommands` are 0 hits repo-wide, and
   `protected-identity-lib.mjs` does not exist. Split C would have repaired a regression the branch
   itself introduced — `main`'s shared `extractPatchDestinations` (`codex-push-lib.mjs:352`)
   already handles the `rename to` spelling. **Operative rule:** a split plan derived from a branch
   review inherits that branch's line numbers; sweep the receiving base for every target symbol
   before implementing.
2. **Agent-self-protection guardrail work is frozen**, revisited only if a real incident
   demonstrates a specific missing control. Guardrails are now classified in three tiers:
   *business safeguards* (money, inventory, customer data, RLS, migrations) — keep and extend;
   *integrity safeguards* (a small, understandable layer keeping those from being silently
   disabled) — keep thin; *recursive safeguards* (machinery protecting the machinery) — stop.
   PR #432 was entirely the third tier.
3. **Control-file edits move to the `ask` tier.** The complete protected set, `Edit` and `Write`
   for each: `.claude/hooks/**`, `.codex/hooks/**`, `.codex/hooks.json`, `.codex/config.toml`,
   `.claude/settings.json`, `.claude/settings.local.json`, `.coderabbit.yaml`, `.husky/**`,
   `package.json`, `.github/workflows/**`, `AGENTS.md`, `CLAUDE.md`,
   `scripts/{check,validate,verify}-*`, `scripts/remove-applied-ledger-entry.mjs`,
   `scripts/write-codex-push-proof.mjs` and `scripts/run-claude-review.mjs`. [Update 2026-09-26:
   `AGENTS.md` and `CLAUDE.md` have since been dropped from this set; the current list is the
   `ask` block in `.claude/settings.json`.]

   **What the `ask` tier actually does here, corrected 2026-08-25 after a CodeRabbit finding:**
   this repository sets `permissions.defaultMode: "dontAsk"` (`.claude/settings.json:3`, a
   deliberate PR #352 decision on 2026-08-08 to stop constant prompting). In `dontAsk` mode an
   `ask` rule is **auto-denied, not prompted**. So in an ordinary session these paths are
   **blocked**, and a deliberate control-file edit requires a session started in a permission mode
   that honours prompts. Mason's decision, 2026-08-25: **keep `dontAsk`** and describe the effect
   accurately, rather than change harness-wide permission behaviour to make the word "prompt"
   true. The same applies to every pre-existing `ask` entry — `Bash(gh pr merge:*)`,
   `Bash(vercel --prod:*)`, `supabase functions deploy`, the edge-function and merge MCP tools:
   under `dontAsk` those are denials, not prompts, and have been since 2026-08-08.

   `ask` was still chosen over an explicit `deny` because the two differ once the mode changes: a
   `deny` can never be satisfied, whereas these become prompts in a prompting mode. An explicit
   `deny` would permanently recreate the maintenance dead-end PR #432's Finding 2c identified,
   which is what forced the "reviewed producer" design (split E) we have just declined to build.

   **This is an accidental-edit tripwire, not tamper prevention** — it is enforced by the agent
   harness, not the OS, and cannot stop `git apply`, `git checkout -- <path>` or a shell write.
   It must never be described as if it can.
4. **Local pre-commit results are advisory, not independent certification.** The ~14 scripts the
   gate executes are writable by the same identity that runs them. The durable boundary is the one
   already outside agent reach: the `protect-main` ruleset, the three required GitHub checks, and
   CodeRabbit review on every PR. [Update 2026-09-27: CodeRabbit stopped being a merge requirement on
   2026-09-02 and became one again on 2026-09-26 — the merge gates require its APPROVED verdict on the
   exact head, and the `protect-main` ruleset again requires one current approving review.]
5. **Local proof is proportionate and external proof remains complete.** Pre-commit now keeps the
   staged-file safeguards that fail fast on ledger omissions, private artifacts, SQL/frontend
   anti-patterns, Claude/Codex manifest drift, and dependency changes. Full lint, typecheck,
   guard/unit tests, coverage, and build run in GitHub CI; pre-push still runs containment,
   typecheck, and build. Workflow-map generation and automatic staging were removed from commit.
6. **CI cancels superseded PR work, never `main` proof.** `ready_for_review` was added; `edited` is
   retained so base-branch retargets rerun proof. All edits run full CI because GitHub treats a
   conditionally skipped required job as successful; a zero-runner edit path would bypass branch
   protection. Concurrency cancels an older run only when a newer event belongs to the same pull
   request. Push runs on `main` use a unique group so the durable deployment record cannot be
   cancelled by another push. Lightweight doc-drift and date-normalized workflow-map
   freshness checks now run in CI. Because containment itself is not a required ruleset context,
   its result is fail-closed into the required SQL Validation job; failure or cancellation cannot
   turn the required jobs into accepted skips. No docs-only shortcut is part of this phase; a future shortcut
   must explicitly exclude `.claude/**`, `.codex/**`, `.github/**`, `.husky/**`, `AGENTS.md`,
   `CLAUDE.md`, `.coderabbit.yaml`, `package.json`, `scripts/**`, `supabase/migrations/**`, and
   `.claude/schema-registry.json`.
7. **A first push no longer rescans all reachable repository history when the destination proves a
   usable default-branch boundary.** Git's hook-supplied actual push location is mandatory. For a
   configured named remote, optimization occurs only when its sole fetch URL and sole push URL both
   match that exact location; pre-push then reads the remote's advertised `HEAD` and excludes that
   ancestry only when the same commit object is already available locally. Direct URLs, divergent
   `pushurl` configuration, missing/unavailable remote heads, malformed responses, and unfetched
   heads retain the conservative full-history fallback. New commits after the remote
   boundary are still scanned completely, including private content added and deleted before the
   new branch tip.

**Incident found during implementation (same session).** Two git-config settings were falsifying
local state, both invisible to every file-watching guard because neither is a file in the repo:

- `core.fsmonitor` at repository scope pointed at a 3-line `patrol` script under the user temp
  directory (`<temp-dir>/patrol-fsmon-<id>/fsmon.cmd`) that reported "nothing changed". Proven by
  controlled test: `git status` reported clean while `git -c core.fsmonitor=false status` reported
  the file as modified; blob hashes confirmed it genuinely differed (`f9032e03…` on disk vs
  `296744f8…` in index/HEAD). `git update-index --refresh` did not fix it.
  **Unset with Mason's approval.**
- `core.hooksPath` in one worktree's config pointed at a **separate checkout outside this
  repository** (`<other-repo-root>/.husky`), so a commit there would have run that repository's
  pre-commit hooks instead of this one's. One worktree of ~37 was affected. **Repointed to
  `<repo-root>/.husky/_`.** *(Superseded 2026-08-31 — see below. `.husky/_` was the wrong target:
  it is generated by `npm install` and gitignored, so in a worktree that never ran an install it
  does not exist and git runs no hook at all, silently. The repository-wide value is now the
  tracked `.husky`.)*

This is the PR #432 threat class — hook trust bound to the wrong repository, and a subvertible
certifying gate — arriving live through a route none of its five splits covered. It reinforces
decision 4 rather than reopening decision 2: the answer is the external gate, not a larger internal
one.

**Operative rule:** before committing, and before reporting a tree clean, re-test with
`git -c core.fsmonitor=false status --short --untracked-files=all` — the `--untracked-files` flag
is required, because a repository or user setting `status.showUntrackedFiles=no` makes plain
`git status --short` omit untracked files, so an empty result would not prove a clean tree. Then
enumerate every configured hook path with
`git config --show-origin --show-scope --get-all core.hooksPath` and confirm the effective value
from `git config --get core.hooksPath`. Treat any value resolving outside this repository as a
stop-and-report, **and any value that resolves to a directory without `pre-commit` and `pre-push`
in it as the same class of finding** — a missing hook is skipped in silence, so absent guards and
foreign guards look identical from the command line. `npm run agent-health` now reports this as
`Git hooks installed`. Checking `config.worktree` alone is insufficient — `core.hooksPath` also takes
system, global and local scope, and precedence decides which one wins. (Verified 2026-08-25: a
single worktree carried two configured values, at `local` and `worktree` scope, so a
worktree-only inspection sees one of them.)

---

## 2026-08-25 — The verified PR 361 E2E credit-demo rows were disposable test data

**Decision:** Mason directed permanent deletion of two verified E2E invoices plus their related credit
application, identified in the owner-approved maintenance instruction; their customer must remain.
Exact production record identifiers are intentionally withheld from this public repository.
**Why:** all three rows were explicitly marked `[E2E]`, distorted recognized-invoice reporting,
and were backed up and dependency-checked before the exact-row purge.
**What this forbids/implies:** this is not general deletion authority; only these three IDs were
approved. The 2026-08-25 purge left both invoice/application counts at zero and the customer at one.

---

## 2026-08-25 — Booking-draw pause RELEASED; draws are back in normal use

**Source:** Mason's explicit in-chat decision, 2026-08-25 ("Ok un pause them then"), after being
told the draw-down chain was fully live and the release was his call.

**What the pause was:** procedural, not mechanical. During the four-migration draw-down rollout
(2026-08-24 → 2026-08-25) Mason and the team agreed not to perform booking draws; no code flag,
schema switch, or RPC guard ever blocked them. "Un-pausing" is therefore this recorded decision,
not a code change.

**Release preconditions verified read-only against live immediately before recording this
(2026-08-25):** all four draw-down migrations applied (ledger through `20260825034622`) plus the
save_job chem-unit apply (`20260825142708`); exactly ONE `draw_down_quote` overload, SECURITY
DEFINER, with the receipt-intent binding (`check_idempotency_intent`) present in the installed
body; both private implementation stages present; **zero `draw_down_quote` retry receipts in the
prior 24 hours** (the clean-slate condition the receipts migration required); function-surface
invariant sweeps (overloads, search_path, plpgsql-check, anon grants) all clean the same day.

**Deliberately NOT claimed:** no end-to-end booking draw was executed as a test — that would have
created real order/money rows, and manufacturing production data for a smoke test is prohibited.
The first real draw is the final proof; whoever is in a session when it happens should read the
resulting order lines read-only and confirm per-tier pricing and whole-cent amounts.

**Operative rule:** stop telling operators draws are paused. Historical documents that say "keep
draws paused" describe the rollout window and are superseded by this entry.

---

## 2026-08-25 — PR #403 closed: the live-ledger recovery exception is NOT in force

**Source:** Mason's explicit approval to close, 2026-08-25, after a triage review against `main` at
`43e141ab`. Evidence:
<https://github.com/masonwells1/CRX_Manager_V1.0/pull/403#issuecomment-5416488045>

**Decision.** PR #403 ("narrow wrapper-verified recovery attestation for ledger-proven migrations")
is closed and will not merge. The narrow live-ledger recovery exception it existed to establish —
letting an already-applied migration be recovered to Git without its already-live SQL blocking the
push proof — is therefore **not in force**, and no entry approving it exists on `main`. Reasons: the
one recovery it was built for was already done by hand on 2026-08-14 (commit `3a2a0ca0`, via
PR #392) without loosening the push-proof gate; the need did not recur across the 188 commits since;
and the attestation machinery needed five Sol adversarial rounds before it was no longer forgeable,
where repo precedent treats 3+ rounds as a size signal (#423 took 8, #432 stalled at 4).

**Operative rule.** A future byte-verbatim recovery uses the manual path proven on 2026-08-14, or
requires a fresh owner decision. Do not cite the exception as approved policy, and do not treat #403
as unfinished work to resurrect. `scripts/write-recovery-attestation.mjs` is absent from `main` by
decision, not by oversight.

**Supersedes.** The forward-reference inside the 2026-08-14 entry "One-time override:
`20260812115238`'s order-line map is published in full", which described the exception as settled
but pending #403's merge. That paragraph was corrected in place on 2026-08-25 (PR #478); this entry
records the reversal in date order per this file's own append-a-new-entry convention. The
publication override itself stands unchanged and never depended on #403.

---

## 2026-08-24 — CodeRabbit reviews assertively and enforces the Hard Rules, without a hard merge block

**Source:** Mason's in-chat decisions, 2026-08-24, after a live audit of the CodeRabbit dashboard,
plan, and usage. Refines the 2026-07-30 CodeRabbit policy; does not touch the throttle decision in
the entry below.

**Decisions.**

1. **`profile: chill` → `assertive`.** `chill` is not a cost control; it instructs the reviewer to
   report less, which is the anti-pattern the Opus-5 tuning rules forbid for review prompts.
   Billing is per file reviewed, never per comment, so the change buys coverage for nothing but
   extra reading.
2. **`request_changes_workflow: false` → `true`.** CodeRabbit now withholds approval until its
   comments are resolved *and the latest commit has been reviewed*. That second clause is
   first-party enforcement of the exact-head problem this repo repeatedly hits, and it is the
   switch that gives error-mode checks any force at all.
3. **Five `mode: error` custom pre-merge checks** encoding existing CRX Hard Rules: RLS on new
   tables, `SECURITY DEFINER` search_path, mutating-RPC idempotency, exact whole-cent money, and
   no edits to already-applied migrations. Each opens with an explicit skip clause so unrelated
   PRs pass trivially — a check that fires on docs work gets ignored, and an ignored check
   protects nothing. Custom checks require Pro+; the org is on Pro Plus.
4. **`docstrings` check off**, `title`/`description`/`issue_assessment` left at warning.
   `override_requested_reviewers_only` stays **false** on purpose: false lets the PR *author*
   override a failing check, and Mason authors every PR here.

**Historical enforcement limit (superseded 2026-08-28).** At this decision's date these produced a
red X and withheld approval but did not disable the merge button because GitHub required zero
approvals. Mason's 2026-08-28 decision above replaced that posture with one required current
approval, stale-review dismissal, last-pusher separation, and administrator enforcement.
[Update 2026-09-26: that 2026-08-28 posture was itself undone — administrator enforcement off
2026-09-01, required review removed 2026-09-02. Since 2026-09-26 the `protect-main` ruleset again
requires one current approving review (stale approvals are dismissed on push, no last-pusher rule,
administrator enforcement still off), the merge gates require CodeRabbit's APPROVED verdict on the
exact head, and a `CHANGES_REQUESTED` verdict still blocks.]

**Also settled: the dashboard is inert and must not be used.** CodeRabbit config sources do not
merge. The repo `.coderabbit.yaml` outranks the repository and organization UI settings, and any
key it omits falls through to CodeRabbit's defaults rather than to the dashboard, unless
"Inheritance" is enabled per level. Verified 2026-08-24: org config YAML empty, Global Overrides
empty, repo set to "Use Organization Settings" with Inheritance off. Every switch in the web UI —
including the "Personalize CodeRabbit" onboarding wizard — currently changes nothing.

**Open item owned by this change.** Whether the five custom checks draw down the usage budget is
undocumented and was not resolved. Baseline to diff against, captured 2026-08-24: $55.00 of an
$80.00 monthly cap, 100 of 320 files remaining, 41% of reviews rate-limited (148 of 358), cycle
resets Sep 16. Mason declined raising the cap. If the checks consume budget, they drop to
`mode: warning` until the next cycle — with the cap held, a check that cannot run is an outage,
not a gate.

---

## 2026-08-24 — A priced job line with no rate typed yet and quantity 0 still SAVES; it is not an underbill to refuse

**Source:** Mason's in-chat decision, 2026-08-24, answering a repeated exact-SHA `gpt-5.6-sol`
finding on the `save_job` chem-unit branch. Reaffirms and extends the 2026-08-24 zero-quantity
rule ("refuse only where a customer's money is actually at stake") against a narrower re-raise.

**The question.** The gate found (HIGH) that `save_job` exempts a zero-quantity line whenever no
usable rate is present, *even when field acreage is positive and the line carries a price*. Its
proposed fix: exempt zero quantity only when the line is customer-supplied, unpriced, or the
acreage is genuinely zero — otherwise raise `CHEM_QUANTITY_UNVERIFIABLE`.

**Why it is not free.** That shape is what the screen produces mid-entry. The ordinary order of
work is fields first, then products: choosing fields sets the acreage, adding a product auto-fills
the tier price, and the rate is typed after. Between those two moments the line is priced, has
acreage, has no rate and carries quantity 0. Refusing it does not refuse a line — one refused line
rolls back the WHOLE job save, which is the round-7 defect three separate reviews already caught
on this same migration.

**The decision.** **It keeps saving.** A line with no quantity bills zero and shows on the invoice
as a zero line; nothing is charged wrongly, and the operator can see it. That is the same judgement
as the original rule: refuse where a customer's money is actually at stake, not wherever a value is
merely unproven.

**The operative rule.** The three zero-quantity exemptions stand as written — `customer_supplied`,
no price, and no usable rate *or* acreage. The recorded residual stands with them: a priced line
whose quantity cannot be derived can still record zero, and a cost-only line can still misstate
margin. Both are accepted, not overlooked.

**Why it is written down.** The gate re-raised this after the same branch had already been marked
CLEAN on byte-identical SQL. It cannot converge on an owner's judgement about acceptable friction —
nothing in the diff settles it — so the decision has to live here. A reviewer raising it again is
not finding something new.

---

## 2026-08-24 — Job totals, acreage and product costs are NOT sensitive in the public repo; customer identity and per-order profit still are

**Source:** Mason's in-chat decision, 2026-08-24, answering a reviewer finding on the `save_job`
chem-unit branch. Refines the standing "public repo, no live financials" rule rather than replacing
it.

**The question.** The exact-SHA `gpt-5.6-sol` gate raised (MEDIUM) that the branch records live
business data in a PUBLIC repository: internal job numbers, exact job cost and revenue totals, and
one identifiable product's exact cost per pound. The proposed fix was to redact the identifiers and
replace the figures with synthetic equivalents.

**The decision.** **Leave them.** Job numbers, acreage, job totals and catalogue costs are not
commercially sensitive at Crop RX's scale, and the figures are load-bearing in a way invented ones
would not be: the tests that replay a live row's exact totals are what prove the migration bills the
same money the database already holds. Substituting synthetic numbers would keep the shape of the
proof while removing the thing it proves.

**The operative rule.** Still redact, here and in FarmRx: customer and farm NAMES, contact details,
order-level identifiers tied to a named customer, and per-order PROFIT or margin. Fine to record:
product names and catalogue costs, job numbers, acreage, job-level cost and revenue totals, and row
counts.

**Why it is written down.** An adversarial gate cannot converge on an owner's business judgement —
nothing in the diff can settle it, so it re-raises the finding every round. Recording the decision
is what ends that loop; a reviewer raising it again is not finding something new.

---

## 2026-08-24 — AP aging measures DAYS PAST DUE; the bucket mapping is a separate, still-open decision

**Source:** Mason's in-chat decision, 2026-08-24, answering the open product question raised by the
Live Foundation Gauntlet Section 9 refresh (PR #457).

**The question.** `get_ap_aging(date)` ages every bucket from `vendor_bills.bill_date`; `due_date`
is never read. An audit initially scored that a HIGH defect. On review that scoring was wrong as
stated: invoice-date aging and due-date aging are both standard accounting views, and nothing in
this repository declared which one the `Current` / `31-60 Days` / `61-90 Days` / `90+ Days` buckets
were meant to express. Calling the existing basis a defect — and queueing a live SQL change on that
footing — would have committed Crop RX to an accounting policy by implication rather than by
decision.

**The decision.** **AP aging measures days past due.** Buckets are computed from each bill's
`due_date`, so a bill inside its terms is not reported as aged no matter when it was issued. With
that contract stated, the live implementation provably contradicts it, and the Section 9 finding is
a genuine HIGH.

**Explicitly NOT decided.** The report exposes only four buckets and has no `1-30`, so days-past-due
must be *mapped* onto them, and the obvious mapping (`Current` = not yet due **through 30 days past
due**) silently merges "not yet due" with "up to a month late". Whether those should be separated —
which needs a fifth bucket and a UI change — is a **second decision Mason has not made**. Do not
assume it, and do not write a test that locks either mapping in until he answers. The question to
put to him: *should `Current` mean "not yet due" only, with a new `1-30 Days` column?*

**Operative rules.**

- Age AP buckets from `due_date`, not `bill_date`. Do not re-open this half.
- Get Mason's answer on the bucket mapping **before** writing the migration or its smoke test.
- `public.vendor_bills.due_date` is `NOT NULL` (verified by live introspection 2026-08-24), as is
  `bill_date`. Do not add null-handling or a null test case; it would assert invented behavior for
  an unreachable input. If that constraint is ever relaxed, revisit this contract first.
- The AP Aging UI labels and CSV export state no basis today. They should state whichever is
  adopted — that holds under either mapping.

**Status.** Recorded only; **no code, SQL, or migration has been written.** [Update 2026-09-26: no
longer true — Mason answered the mapping on 2026-08-26 (entry below) and
`supabase/migrations/20260826222000_correct_ap_aging_due_date_buckets.sql` is applied live (ledger
`20260901045346`). The scope note the original entry pointed to (`.claude/handoffs/SCOPE-ap-aging-days-past-due.md`)
was never committed and does not exist; no scope note is available.] Full finding: HIGH 1 in
`docs/audits/gauntlet/2026-08-23-section-09-purchase-orders-receiving-vendor-bills-ap-refresh.md`.

---

## 2026-08-26 — AP aging uses five due-date buckets; Current means not yet due

**Source:** Mason's in-chat decision in the Section 9 remediation task, replying `ai approve` to
the recommended fifth-bucket proposal.

**The decision.** `Current` means not overdue: bills due on or after the Chicago report date. A
separate `1-30 Days` bucket holds bills one through 30 days past due, followed by `31-60`, `61-90`,
and `Over 90`. The UI labels the first bucket `Current (Not Due)` and the CSV states the same basis.

**Boundary contract.** Due today is current. Days 1 and 30 are `1-30`; days 31 and 60 are `31-60`;
days 61 and 90 are `61-90`; day 91 and later are `Over 90`. Age is always calculated from
`vendor_bills.due_date`, never `bill_date`.

**Why.** This keeps a bill inside its agreed payment terms out of overdue totals without combining
it with a bill that is already late. It supersedes only the still-open bucket-mapping portion of
the 2026-08-24 entry above; the days-past-due basis remains unchanged.

---

## 2026-08-24 — CodeRabbit config: stop spending the review budget on half-finished commits

**Source:** Mason's in-chat decisions, 2026-08-20 through 2026-08-24. Supersedes nothing; refines
the mechanics of the 2026-07-17 / 2026-07-30 standing CodeRabbit review policy in `AGENTS.md`,
which is unchanged. This entry covers the **configuration** half of the work opened as PR #441.
The merge-gate enforcement half is parked — see "What is deliberately not here" below.
[Update 2026-09-26: `AGENTS.md` no longer carries a standing CodeRabbit policy section; it lists a
CodeRabbit review of the frozen head as one step of the protected path in `.claude/commands/ship.md`.
From 2026-09-02 to 2026-09-26 that review was held by convention; since the 2026-09-26
autonomous-landing entry the merge gates require CodeRabbit's APPROVED verdict on the exact head.]

**The problem.** CodeRabbit was refusing reviews for two *different* reasons, and the distinction
matters because only one of them is fixable with money:

1. **Fair-usage throttle.** 61 included review attempts in 7 days dropped the org from Pro's 5
   reviews/hour to the floor — 1 review/hour, one at a time. Attempt *count* drives this, not spend.
2. **Usage spending cap.** Separately, large reviews were refused with "This review is too large to
   run within your organization's remaining usage spending cap."

**What was measured.** The org was on **Pro** (CodeRabbit's own run-configuration block on PR #434
reported `Plan: Pro`). After Mason raised the cap the same block reports **`Plan: Pro Plus`** on
FarmRx PR #26 — the billing change moved the tier, not just the cap.
`auto_pause_after_reviewed_commits` sat at its default of 5 and auto-review re-runs on every push,
so each PR could spend five attempts on mid-work commits. Recent PRs are commit-heavy — #429 had 21
commits, #433 had 11, #431 had 8 — across 12 PRs in roughly two days: 12 × 5 ≈ 60, the entire
weekly allowance. The failure mode ran the dangerous direction: the budget was consumed by
**half-finished intermediate commits**, and the runs that got refused were the ones on finished
code. **PR #429 (21 commits) and PR #434 both posted "Review limit reached."** #429 merged with its
later commits never auto-reviewed.

**Decisions.**

- **Mason raised the usage spending cap** (billing tab), then raised it again, stating he would
  rather spend more than lose review quality.
- **Report sections stay ON at their defaults** — sequence diagrams, related PRs/issues,
  linked-issue assessment, suggested labels/reviewers, changed-files summary. Turning them off was
  proposed as a cost saving and Mason declined: he will not trade any possible review context for a
  cheaper report. Do not re-propose disabling them to save spend.
- **`auto_pause_after_reviewed_commits: 2`.** Mason initially objected, on the belief that a higher
  number meant "it reviews my changes before merge." It does not. The setting pauses *automatic*
  review after N reviewed commits on a PR — ordinary non-draft PRs included, not only GitHub drafts
  — after which later pushes are not auto-reviewed until someone comments `@coderabbitai review`,
  which resumes it. So the number caps how many **intermediate** commits get reviewed for free; it
  guarantees nothing about the final one, and at 5 it was actively starving the runs that mattered.
  **Settled by Mason, 2026-08-22: keep 2.** (Wording in the config corrected after CodeRabbit
  flagged the original "mid-work drafts" phrasing as inaccurate on FarmRx PR #26.)
- **The actual pre-merge gate is a fresh review on the final commit, proven by SHA** — the standing
  policy in `AGENTS.md`, with the procedure in `.claude/skills/deploy-check/SKILL.md`. A review
  **with findings** creates a review object whose structured `commit_id` must equal the current
  `headRefOid`. A **clean** review creates no review object at all, so its only evidence is
  CodeRabbit's canonical walkthrough stamp naming that same head. Check both endpoints; if neither
  binds, comment `@coderabbitai review`, wait, and read it. **`submitted_at` is not proof** — any
  reviewer's timestamp satisfies a timestamp check, and a review of the previous commit can start
  before the final push and finish after it. Never merge on a review that predates the final commit.
- **A green `CodeRabbit` status check is not proof the head was reviewed.** On FarmRx PR #26 the
  check read **pass** while the three reviewed commits were `358e3a8`, `cc28976`, and `ae0e6b1` —
  not the head, `9abaf18`.
- **Refresh a stale branch before spending a review attempt, and stop on any non-`CLEAN` state.**
  `BEHIND` is the common case and `gh pr update-branch` fixes it, but `DIRTY`, `BLOCKED`,
  `UNSTABLE`, and `UNKNOWN` all mean the merge cannot proceed as-is, and requesting a review while
  in one of them can burn an attempt against a head that is about to move.
- **`path_instructions` extended** with rules settled since the July config: integer-cent parsing
  before money arithmetic, the `<table>_<column>_whole_cents_chk` naming, explicit UTC →
  America/Chicago conversion for business-day logic, and **two** blend patterns
  (`src/**/[Bb]lend*/**` and `src/**/*[Bb]lend*`) marking blend tickets as a money path. One
  pattern alone misses files *inside* a blend-named folder, because `src/**/*[Bb]lend*` matches
  only the filename component.
- **`knowledge_base.code_guidelines`** now points CodeRabbit at `AGENTS.md`, `CLAUDE.md`,
  `docs/reference/gotchas.md`, and `docs/workflows/`, so it reviews against the repo's own written
  contract rather than only the inline path instructions.

**A positive `path_filters` pattern switches off review for everything else.** Both CodeRabbit and
the Codex reviewer recommended adding a positive `**/package-lock.json` filter, to override
CodeRabbit's built-in ignore of lock files. Applied literally on FarmRx PR #26, the next review
answered **"No files to review"** — on a PR whose one changed file was `.coderabbit.yaml` itself.
Once *any* non-`!` pattern exists in `path_filters`, only files matching a positive pattern are
reviewed. Two well-meant lines silently disabled code review for the whole repo, and the result
reads as a clean pass rather than an error.

A leading `**` restores default-include breadth, but it is not free: it also opts **out of
CodeRabbit's curated default ignore list**, so dependencies, build output, generated code,
binaries, media, and source maps become reviewable and must be re-excluded by hand or every review
inflates. That is why the two repos differ. FarmRx carries the `**` + lockfile-include +
hand-maintained-ignores form, because a lockfile there has shipped as the sole functional change.
**CRX stays exclusion-only**, because its problem was review budget and hand-maintaining an ignore
list CodeRabbit already curates is the worse trade. The lockfile-only blind spot on CRX is a
documented, accepted gap, not something this change closed.

**An exclusion must name a mechanism, not a directory.** The config opened with `path_filters`
covering `docs/archive/`, `docs/audits/`, `docs/loops/`, `docs/build-loops/`, `docs/handoffs/`, and
the generated `.agents/` adapters — 340+ files. Four review rounds took all of it apart, each time
for the same reason:

- A blanket `!docs/audits/**` also hid real executable programs
  (`docs/audits/ordering-cycle-review-2026-08-09/workflow.mjs` and `build-report.mjs`).
- Scoping to `*.md`/`*.json` still hid **live agent control files**:
  `architecture-weakness-audit-prompt.md` and `foundation-ultra-review-prompt.md` are the canonical
  instructions their slash commands tell an agent to "read that file and execute it exactly", and
  `codex-driven-bug-hunt/LEDGER.json` is state automation reads and writes. On a **public** repo an
  excluded agent-control file is a prompt-injection path into privileged automation, not a
  cost-control question. The same defect then turned up untouched in `docs/loops/`,
  `docs/build-loops/`, and `docs/handoffs/`.
- A `[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-*.md` carve-out inferred "inert report" from the
  *shape of a filename*: of the 57 matches, 23 are prompts, handoffs, ledgers, plans, or go-live
  execution docs.
- `docs/archive/` went too. "Archive" is a naming convention, not a property, and automation does
  read those files — `.claude/agents/rls-security-reviewer.md` sends a security-reviewing agent to
  an archived incident disposition for the patterns it hunts.

**`.codex/` was never excluded.** Only `.agents/` is generated (it is the sole `TARGET_ROOT` in
`scripts/sync-agent-workflows.mjs`); every tracked file under `.codex/` is hand-maintained,
including `production-action-guard.mjs`, which gates live mutations, pushes, and merges. Excluding
it would let a PR that only weakens that guard skip review entirely.

**Decision: this config ships with no `path_filters` block at all.** The exclusion list is empty,
so **no repository-specific path is excluded**. That is not the same as "everything is reviewed":
CodeRabbit's own curated default ignore list — lock files, binaries, generated code, media, source
maps — still applies underneath, and declining to exclude those paths does not make them
reviewable. Only an explicit positive pattern would, at the cost described above. That default list
is exactly where the lockfile blind spot comes from. The remaining candidate — `!.agents/**` — is defensible
(the adapter-drift check `scripts/check-agent-workflows.mjs` runs inside the required
"Lint, Type Check, Test, Build" status check, so a hand-edit there cannot ship unreviewed), but it
saves little review allowance and it is the one line that kept drawing High findings. It parks with
the repository-walking test that enforces the rule.

**What is deliberately not here.** PR #441 opened as this config change and, over eighteen review
rounds, grew a second half: an **executable pre-merge gate** in
`.claude/skills/deploy-check/SKILL.md`, `.claude/hooks/pr-merge-guard.mjs`, and
`.codex/hooks/production-action-guard.mjs` that binds a merge to exact-head CodeRabbit evidence and
`--match-head-commit`, plus the `path_filters` exclusion and its coverage test. **Mason parked that
half on 2026-08-24** — the loop was self-sustaining (the PR edits guard machinery → guard machinery
is a risky path → risky paths need a clean exact-SHA Codex proof → each guard fix is new guard code
to review), and six CodeRabbit reviews in one day made the per-round cost real. Three Codex Highs
are outstanding on it. It stays open as PR #441 in draft. [Update 2026-09-26: PR #441 was closed
unmerged on 2026-08-27; its config half shipped separately as #456.]

**Known consequence of shipping this half alone, stated plainly.** Lowering
`auto_pause_after_reviewed_commits` from 5 to 2 reduces *automatic* review coverage while the
compensating control — reading a fresh review of the final commit before merging — remains a
**written procedure, not enforcement**. Codex raised this as High and it is correct as stated.
Mason's settled call (2026-08-22, reaffirmed at the park on 2026-08-24) is to keep 2 and land the
enforcement separately rather than hold the config behind it.

**Operative rules.**

- Never add a positive (non-`!`) pattern to a `.coderabbit.yaml` without testing it on FarmRx first
  and confirming a real source file still appears under "Files selected for processing".
- Before adding any exclusion, name the mechanism that makes those files inert and point at the
  check that fails if they stop being inert. A directory name is not a mechanism. If a document
  really is inert, move it into `docs/archive/` after looking at it — a decision someone makes
  about a specific file, not a pattern that guesses.
- Do not treat `auto_pause_after_reviewed_commits` as the pre-merge gate. Read a fresh CodeRabbit
  review of the final commit before merging, and bind it to the head SHA, not to a timestamp or to
  a green status check.
- "Review limit reached" is a *temporary* state that refills. It is never evidence that a PR was
  reviewed, and never a reason to merge without one.
- Treat reviewer advice as a hypothesis to test, not a patch to apply. On this work three findings
  were right and fixed; the fourth would have switched off review for the whole repository.

---

## 2026-08-24 — Oversized migrations get a second door, not a second lock

**Source:** Mason's in-chat approval, 2026-08-24, after the draw-down cutover half 2 could not be
applied.

**The problem.** `mcp__supabase__apply_migration` accepts `{project_id, name, query}` — a pasted
string, no file path. `migration-apply-guard.mjs` binds the reviewer proof to
`sha256(transmitted query)`, and `scripts/write-apply-proofs.mjs` pins that hash to the on-disk
file (CRLF→LF normalized). Those two facts are good and stay: together they guarantee the SQL that
runs is the SQL that was reviewed. But they made
`20260816120000_draw_down_split_order_lines_by_price_tier.sql` — 162,022 bytes / 2,891 lines —
**unappliable**. No single tool call re-emits that byte-exact, so the hash never matched. The
migration was blocked by its own size, not by any review finding; both charters had returned CLEAN.

Splitting it was not available: its preflight compares `pg_proc.xmin` on the barrier wrapper
against its own transaction id and aborts with `DRAW_DOWN_CUTOVER_BARRIER_UNCOMMITTED` if the two
halves share a transaction. The management-API direct-POST channel would have carried the bytes but
bypasses the PreToolUse hook entirely — no ordering preflight, no reviewer proof, no Codex gate —
and was deliberately not used.

**Decision.** Move the apply rules into a shared module, `.claude/hooks/migration-apply-lib.mjs`,
and give the file bytes their own gated caller, `scripts/apply-migration-file.mjs`. Both the
PreToolUse hook and the script ask the identical `evaluateMigrationApply()` for a verdict. The
transform of the existing checks is mechanical; block-message text is preserved verbatim and
`migration-apply-guard.test.mjs` still passes unchanged at 86 assertions.

**Operative rules.**

1. **One rule book.** Never reimplement or copy the apply checks beside a caller. Two copies drift,
   and the looser copy becomes the way in. A new caller imports `evaluateMigrationApply` or it does
   not ship.
2. **No ungated transmission path.** `apply-migration-file.mjs` must have no route to `fetch()`
   that skips the gate, and a throw inside the rule book is a REFUSAL, never a pass. The
   direct-POST management-API channel remains for read-only `BEGIN..ROLLBACK` proof bundles only —
   do not reach for it to land a migration.
3. **The door that applies invalidates the snapshot BEFORE transmitting, then rebuilds it.** The
   script writes the ledger row `apply_migration` would have written (`statements` as ONE element,
   matching live rows) inside the same transaction, deletes `applied-migrations.json` before the
   request, and rebuilds it from a fresh ledger read after. Refresh-on-success-only is NOT enough:
   an apply that commits followed by a failed ledger re-read leaves a snapshot still "fresh" by the
   clock but missing the row just written, so the next apply can replay a migration older than the
   one just applied. An apply is the real invalidator, not elapsed time. Both post-apply failure
   paths exit non-zero and say plainly that the migration IS applied.
4. **A dry run is the default.** `--confirm` is required to transmit, and passing the gate remains
   a FLOOR, not authorization — an interactive session still needs Mason's explicit in-chat OK.
5. **Migrations that manage their own transactions must not use this door — enforced in code.**
   `.claude/hooks/migration-wrappability-lib.mjs` refuses top-level transaction control and
   non-transactional statements before anything is wrapped, and refuses anything it cannot tokenize.
   The first revision only *documented* this and hand-checked the one target migration; CodeRabbit
   (Major) and Codex (P2) both caught that nothing re-checked it, so the next caller would have
   inherited a promise the code did not keep.
6. **The Codex production guard must know every live-apply spelling.** Codex's own review found
   `scripts/apply-migration-file.mjs` reached production while every other migration path was blocked
   in `.codex/hooks/production-action-guard.mjs` (P1). Adding a new production-mutating command
   without wiring it into that guard is the defect, not an oversight to fix later. Editing that guard
   re-pins its blobs in `scripts/apply-live-testdata-maintenance-20260812.mjs` in the same change.
   [Update 2026-09-26: the re-pin half is obsolete — that maintenance script was deleted in #622
   (2026-09-05 entry), so editing the guard no longer needs a blob re-pin. The wiring rule stands.]

7. **The apply target is pinned to CRX production; there is no `--project` flag.** Round 4 found
   that parameterizing the ref was unsound: `applied-migrations.json`, the reviewer/Codex proofs and
   the `AUTOPILOT.on` flag are all checkout-wide and assume ONE project. Applying elsewhere would
   overwrite the snapshot production ordering is judged against with a foreign ledger, and CRX-local
   proofs would authorize a target they never reviewed. Restricting is the honest fix. If another
   target is ever needed, scope those three things to the ref FIRST — never re-add the flag alone.
   (A concrete instance of the standing lesson that parameterizing a constant breaks its downstream
   assumers.)
8. **A wrong entry in a "cannot run in a transaction" list is a defect, not a safe over-refusal.**
   Round 3 removed `ALTER TYPE … ADD VALUE` (transaction-safe since PostgreSQL 12; live server
   verified at 17.6, and the error advised an impossible split that hit the same rule) and
   `DROP OWNED` (destructive but transactional — that is the destructive gate's job). Over-refusal
   rejects legitimate work and teaches the operator something false about PostgreSQL.

9. **The ledger name is derived from the migration filename; there is no `--name` flag.** Round 5
   (Codex P1, landed as a follow-up after #460 merged) found `--name` was caller-controlled input
   that TWO checks trusted differently: `--name 99999999999999_alias_<oldstamp>_old_migration` still
   matched the reviewer proof by SUBSTRING, while `checkMigrationOrdering` read the FIRST 14-digit
   stamp and ruled the stale SQL newer than everything applied — the out-of-order replay the gate
   exists to stop. Rename the FILE if the ledger name must change.
10. **Every live-apply spelling must be registered with the hold latch.** `isBuildActionUnderHold()`
    knew `apply_migration` and the Supabase CLI forms, but the file-bytes door is a *Bash command*,
    so the tool-name set never saw it — a mid-session "stop" from Mason would not have paused a live
    migration through it. `apply-migration-file` is now in `BUILD_BASH_RE`; add any future spelling
    there in the same change that creates it.

11. **The ledger name must be CANONICAL — one 14-digit stamp, at the start, none elsewhere.**
    Removing `--name` (rule 9) was only half the fix, and half a fix is the same bug. The *filename*
    is caller-controlled too: Codex copied a reviewed migration to
    `99999999999999_alias_<old-name>.sql` and reproduced the whole replay — the proof still matched
    (names compare by SUBSTRING and the alias CONTAINS the original name), the queryHash still
    matched (same SQL), and ordering read the alias's FIRST stamp as newest. The real script exited
    0. An alias needs a *second* stamp to carry the original name, so requiring exactly one rejects
    the attack by construction while every real migration passes unchanged. Fix the mechanism —
    name-to-proof substring matching feeding a name-derived ordering stamp — not the spelling.
12. **Reject a removed flag in EVERY spelling, before resolving anything else.**
    `argv.includes("--name")` matched only a standalone token, so `--name=alias` slipped through,
    and the check ran after file resolution so a missing file reported a path error instead of the
    refusal. Match `^--flag(=|$)` and refuse first.

13. **Substring proof-matching WAS the replay mechanism; the file-bytes door requires exact
    proof-name equality.** Rules 9 and 11 each closed a *shape* of the alias and left the mechanism
    intact — round 7 defeated the stamp-count rule with a legacy 8-digit name
    (`20260210_fix_rls_critical_issues` → `99999999999999_alias_20260210_fix_rls_critical_issues`
    has exactly ONE 14-digit stamp), and Codex reproduced `APPLY GATE PASSED` on a real dry run.
    `evaluateMigrationApply({requireExactProofName: true})` binds a proof to exactly one migration;
    `scripts/apply-migration-file.mjs` sets it. Sharpening the point: that legacy name cannot be
    applied honestly either — the ordering guard refuses any candidate without a 14-digit stamp — so
    its proof was only ever useful to an alias that carried one.
    **Known remaining weakness, stated not buried:** the PreToolUse hook still matches by substring,
    so the same alias attack applies to the MCP `apply_migration` path. That is pre-existing, was not
    introduced by this work, and is NOT fixed here — tightening it changes behaviour for every MCP
    apply and deserves its own reviewed change.

**Three instances of ONE root cause.** `--project` (round 4), `--name` (round 5), and the
wrappability list's wrong entries all came from the same mistake: adding flexibility, or asserting a
restriction, without checking what downstream already assumed. A parameter is not free — every check
that reads it inherits a trust relationship nobody wrote down.

**What this round cost, and why it is recorded.** Three reviewer findings on PR #460 were all real:
an unenforced precondition, an unguarded production spelling, and an `allow`-by-default branch in the
hook (`decision === "block"` blocked, so any unrecognised verdict passed). None were style. The
enforcement fix then failed on its first run against the real 162KB migration — it reused the
destructive classifier's stripper, which keeps `CREATE FUNCTION` bodies visible, and read a PL/pgSQL
`END;` as a transaction commit. That was caught by **running the real file**, not by the unit tests,
which had passed by luck because their function body ended `END` with no semicolon. The regression
cases now pin the terminated form and were mutation-proved to fail without the fix.

**Verification standard applied.** The guard was mutation-tested, not just run green: each check
was disabled in turn and the suite was required to go red. The first pass exposed a real weakness in
the *tests* — disabling the missing-snapshot check still produced a refusal (the read threw and the
catch failed closed), so a banner-only assertion stayed green while the check it named was gone.
Assertions now pin the specific message per condition. `.claude/hooks/migration-apply-lib.test.mjs`
is wired into `test:correction-guards`.

---

## 2026-08-20 — The project no longer pins `autoCompactWindow`; the user-level value governs

**Source:** Mason's in-chat decision, 2026-08-20, while setting up switchable context profiles.

**The problem.** `.claude/settings.json` carried `"autoCompactWindow": 500000` at the top level.
Per the settings precedence chain (managed → CLI args → `settings.local.json` → `settings.json` →
`~/.claude/settings.json`), that project value **beats** the user-level setting. The practical
effect: running `/autocompact <n>` inside this repo appeared to succeed but changed nothing,
because `/autocompact` writes to *user* settings, which the project file then overrode. The
threshold was effectively frozen at 500k for every session in this repository.

A second effect: the pin shortened the usable stretch before summarization. `autoCompactWindow`
is a compaction *trigger*, not a ceiling on the model's context window — the window is set by the
model and provider, not by this setting, and the pin does not change it. Capacity is 200K by
default; 1M is available only where the model and route support it (native support, a `[1m]`
alias, or gateway routing), so treat the suffix as a request that may be a no-op rather than a
universal switch. On a session that *did* have 1M, the 500k pin still summarized at half the
available room, so the span of unsummarized conversation was far shorter than the model could
actually hold.

**Decision.** Remove the `autoCompactWindow` key from `.claude/settings.json` entirely. The
project no longer expresses an opinion on the compaction threshold; the user-level value in
`~/.claude/settings.json` governs, and `/autocompact` works as documented inside this repo.

**Operative rule.** Do not reintroduce a top-level `autoCompactWindow` into
`.claude/settings.json` or `.claude/settings.local.json`. A project-level pin silently disables
per-session threshold control for everyone working in the repo, including every parallel
worktree. If a future task genuinely needs a fixed threshold, use the `--autocompact` flag, which
applies only to the session it launches, or `CLAUDE_CODE_AUTO_COMPACT_WINDOW`. Mind the scope
difference on the environment variable: set inline for one invocation it affects only that run,
but **exported** into a shell profile or a CI environment it applies to every Claude Code session
launched from there. It also sits at the top of the precedence chain — it overrides
`/autocompact`, `--autocompact`, and any `autoCompactWindow` in a settings file — so an
accidentally exported value is harder to notice than a project pin, not easier.

**Not changed by this entry.** Nothing about model selection, effort level, or any guard is
affected. This is a harness-configuration change only; no money, schema, RLS, or migration
surface is touched.

---

## 2026-08-20 — Draw-down intent cutover keeps the 24-hour zero-receipt freeze

**SUPERSEDED 2026-08-25 — the draw-down chain, including the receipt-intent binding, is applied
live and the draw pause was released; "keep draws paused" no longer applies. See the 2026-08-25
"Booking-draw pause RELEASED" entry above.**

**Source:** Engineering fail-closed design choice, 2026-08-20. The 24-hour freeze window still
requires Mason's scheduling approval before any separately authorized live apply.
**Decision:** Keep the pending draw-down intent migration's fail-closed requirement that no
unexpired legacy draw receipt exists before cutover; because receipts live for 24 hours, schedule a
deliberate 24-hour no-successful-draw window before any separately authorized apply.
**Why:** The shared retry helper would handle each legacy receipt safely — an exact retry refuses the
duplicate business write and returns the already-committed receipt, rather than erroring or returning
nothing (`scripts/smoke/smoke-draw-down-quote-intent-binding.sql`) — but a planned off-season or
weekend freeze gives the wrapper a clean invariant and removes ambiguity from a money/inventory cutover.
**What this forbids/implies:** do not weaken the zero-receipt preflight to avoid the wait. Verify zero
read-only, keep draws paused through commit, and obtain separate live-apply authority; this PR applies nothing.

---

## 2026-08-19 — Two of Sol's review findings declined by the owner (D-W, D-X)

An independent adversarial review of the product data model plan (Codex `sol`, `gpt-5.6-sol` at
high effort; full text in `docs/audits/2026-08-19-sol-adversarial-review-product-data-plan.md`)
returned **NOT SAFE AS WRITTEN** — 8 blockers, 22 high. Two findings asked for changes that are
business calls rather than technical ones. Both were put to Mason and **both were declined.**

**D-W — cancelled EPA registrations stay sellable.** Sol's finding 26 argued that "warn loudly,
keep selling" is unsafe as a blanket rule, because sell-through rights depend on the specific
cancellation order and some carry a hard sale cutoff date; it wanted the system to fail closed
when authorization cannot be confirmed. Mason: *"Don't worry about it, let it be sold."* **D-T
stands unchanged — warn, never block.** No sale-blocking gate is to be added, and this is not to
be re-opened by a later session reading the review and treating finding 26 as outstanding.

**D-X — the quality tier stays a display concern.** Sol's finding 19 argued the tier is a property
of the sellable product, not of a brand record, and wanted it moved onto `products` with
database-enforced cross-tier substitution rules. Mason: it only affects glufosinate and
mesotrione, and that is too narrow an edge case to justify the work. **Accepted — no schema
change.** The protection that matters survives at the display layer, where **D-O and D-P already
put it**: the tier is always shown, the tiers are never presented as interchangeable on matching
actives alone, and the adjuvant bias running against the premium product is stated on screen.
A builder must not add `sourcing_tier` to `products` or build substitution rules.

**Operative rule:** findings 19 and 26 are closed by owner decision, not by being fixed.

*This paragraph was written before revision 3 landed and originally said 32 findings remained
open, naming the WP-4 / D-A contradiction as unresolved. That is now stale, and the stale version
understated the progress rather than the risk. Corrected on 2026-08-20 (CodeRabbit, PR #435).*
**Current disposition:** all 8 blockers and 14 of the 22 high findings were fixed in revision 3,
including the WP-4 / D-A contradiction that would have stored salt-form concentrations on the
canonical acid and silently overstated active per gallon by ~35%. **Still open:** findings
20, 21, 22 and 24 — all Phase 2/3 comparison and rate-source behavior, which must settle before
Phase 2, not before WP-0 — plus 30 (parked-migration ownership, blocking WP-1's first migration)
and the process-honesty items 32, 33, 34. **Finding 16 was moved out of that deferred set on
2026-08-20**: it reads as Phase 2 comparison behavior, but which concentration is authoritative is
decided by WP-4's live write in Phase 1, so it is now answered there as a database invariant.
The ledger's cycle log is the authoritative record.

**Source:** `docs/plans/2026-08-19-product-data-model-BUILD-PLAN.md` §0 (D-W, D-X);
`docs/audits/2026-08-19-sol-adversarial-review-product-data-plan.md`.

---

## 2026-08-19 — The purchase-order "mirror" CHECK clears the money gate, as a closed two-column exception

**Source:** Mason's in-chat decision, 2026-08-19, answering the question PR #420 recorded as open in
the 2026-08-10 entry below ("Open, not settled: whether the mirror form clears the AGENTS.md gate").
That paragraph has been marked **SETTLED** and now points here; this entry is the operative text.

**The question.** The AGENTS.md money gate requires "an active finite whole-cent CHECK". Eleven of
the thirteen live money-scale CHECKs use the rounding form this log specifies. Two do not:

```sql
-- purchase_orders_total_cost_whole_cents
CHECK (total_cost >= 0 AND total_cost = (total_cost_cents::numeric / 100.0))
-- purchase_order_items_unit_cost_whole_cents
CHECK (unit_cost >= 0 AND unit_cost = (unit_cost_cents::numeric / 100.0))
```

The **mirror form** carries no `round()` and no finiteness bound. Does a CHECK that never names
`Infinity` satisfy a gate whose wording is "finite"?

**What was measured, read-only against live on 2026-08-19.** The mirrored cents columns are
`GENERATED ALWAYS AS (round(<dollars> * 100)::bigint) STORED` (`pg_attribute.attgenerated = 's'`),
and both dollar columns are `numeric NOT NULL DEFAULT 0`. Every *non-finite or overflowing* route
is closed before the CHECK is ever consulted, because the generation expression is computed first
and its cast raises; fractional cents are what the CHECK itself rejects:

| Probe | Live result |
|---|---|
| `round('NaN'::numeric * 100)::bigint` | ERROR `0A000: cannot convert NaN to bigint` |
| `round('Infinity'::numeric * 100)::bigint` | ERROR `0A000: cannot convert infinity to bigint` |
| `round('-Infinity'::numeric * 100)::bigint` | ERROR `0A000: cannot convert infinity to bigint` |
| `round(1e17::numeric * 100)::bigint` | ERROR `22003: bigint out of range` |
| Fractional cents `1.005`, `0.005`, `1.0000000001`, `0.001`, `0.0049999` | all fail the mirror predicate |
| Whole cents `12.34`, `12.340000`, `0` | all pass (`numeric` equality ignores trailing scale) |
| Direct write to `*_cents` | impossible — PostgreSQL forbids writing a `GENERATED ALWAYS` column |
| Live data | 34 `purchase_orders`, 194 `purchase_order_items`, **0** fractional-cent rows; both constraints `convalidated = true` |

**No fail-open exists.** An adversarial sweep for a non-whole-cent value the mirror form would
*accept* found none. Two ceilings sit far above any real order, and both reject rather than accept.
Above roughly $10¹⁶ `numeric` division stops carrying two decimals, so the form starts rejecting a
few legitimate whole-cent values (`1234567890123456789 / 100.0` returns `12345678901234567.9`); the
exact onset is leading-digit dependent, since `numeric` picks its result scale in four-digit groups
(`1000000000000000899 / 100.0` is still exact at `10000000000000008.9900`). Higher still, at
`9223372036854775807 / 100.0` = `92233720368547758.1`, the generated cents column overflows bigint
outright. In both regimes the form errs closed, never open, and the nearer of the two ceilings is
more than ten orders of magnitude above any real purchase order.

**Decision.** The two constraints above **satisfy the money gate**, as a named exception covering
those two columns only. The gate's purpose — no fractional cent and no non-finite value reaches
storage — is met and was proven, and requiring a live migration on two money tables to restate a
guarantee already enforced would spend real risk for no change in behavior.

**Operative rule.**

1. `purchase_orders.total_cost` and `purchase_order_items.unit_cost` are **approved compatibility
   exceptions**, not tracked debt. Do not re-raise their **gate status**. This settles the gate
   question only: converting them to authoritative bigint cents remains open programme work under
   the standing rule, exactly as the 2026-08-10 entry says, and nothing here closes that.
2. The exception is **closed**. The mirror form is not a second approved shape. Every new or
   changed money column uses the rounding form this log specifies, named
   `<table>_<column>_whole_cents_chk`. The mirror form only holds when the cents side is a
   generated column that can never be independently NULL; copied onto an ordinary nullable cents
   column it fails open silently, because `col = NULL` is NULL and a NULL CHECK passes. (The dollar
   columns here are also `NOT NULL`, which is belt-and-braces rather than what closes the hole.)
3. A money column with **neither** shape still does not clear the gate. Unchanged — and that is
   most of them: 11 live columns carry the rounding form, these 2 carry the mirror form, and the
   remaining ~29 `numeric` money columns carry no scale CHECK at all and stay tracked findings.

**The obvious hardening is the wrong hardening.** Appending `> '-Infinity' AND < 'Infinity'` to the
mirror constraints would look like a fix without being one. The genuine weak point is that
enforcement here is split across three schema objects — the CHECK, the generation expression, and
the dollar column's `NOT NULL` — and only the first is a CHECK an auditor would grep for.
`ALTER TABLE ... ALTER COLUMN total_cost_cents DROP EXPRESSION` turns the cents column into an
ordinary nullable column; from then on any row written without an explicit cents value — which is
every write the app makes, since no caller names that column — evaluates the CHECK to NULL and
passes unexamined. An appended finiteness clause would not prevent that; the rounding form would,
because it is self-contained in one object.

**Follow-up (low priority, not scheduled, needs its own approval).** If these two are ever
hardened, the change is to **replace** each mirror predicate with the rounding form
(`CHECK (col = ROUND(col, 2) AND col > '-Infinity' AND col < 'Infinity')`, plus `col >= 0` to keep
the existing non-negative guarantee), renaming to the `_whole_cents_chk` convention — **not** to
append a clause to the existing predicate. That is a live schema change on money tables and gets
Mason's separate approval, a migration review, and the Codex gate. Live data is clean (0 dirty rows
of 228), so it would go on `VALID` from the start, never `NOT VALID`.

**Provenance worth knowing.** The mirror form arrived in
`20260716183501_purchase_order_integer_cents` (2026-07-16), which **predates** the 2026-08-10
whole-cent decision. Its header comment states purchase-order money "must be calculated in integer
cents", but the implementation made cents a `GENERATED` mirror *derived from* dollars, leaving
dollars authoritative. The shape was never chosen as an alternative to the gate — it simply arrived
first, and no conversion to authoritative cents has happened anywhere on this schema.

**Naming — the convention describes what to write next, not what is already there.** These two
constraint names end in `_whole_cents`, not `_whole_cents_chk`. Three of the eleven rounding-form
constraints diverge too, ending in `_cent_scale_chk`
(`products_current_cost`, `order_items_price_per_unit`, `quote_items_price_per_unit`). All four
divergences are pre-existing and none is evidence of a problem. Identify a constraint by its
predicate shape, never by its name, and do not open a renaming migration on live money tables to
chase the convention.

---

## 2026-08-19 — Product data model: eleven owner decisions taken up front so the executor never blocks

**Source:** Mason answered eleven questions in one sitting, 2026-08-19, explicitly so that
*"when codex starts to work it doesn't have to ask me anything."* Full text as **D-L … D-V** in
`docs/plans/2026-08-19-product-data-model-BUILD-PLAN.md` §0.

**The three with consequences beyond their own question:**

**D-O — the quality tiers are not clean substitutes.** Asked what actually differs between
`Gen Liberty` and `Gen Liberty: Higher Quality`, Mason answered: *"same chemistry better
manufacturer and usually higher surfactant loads, AI ingredient same but everything else is
higher quality, it also costs more."* The active ingredients match; **the inerts do not.** This
settles C-43 and constrains every later phase: family grouping, product matching, and the
comparison tool must surface the tier and may never present the pair as interchangeable on the
strength of matching actives alone.

**D-P — the adjuvant exclusion is a biased exclusion, and the bias has a direction.** Mason
previously excluded adjuvant cost from the comparison. D-O means the premium product carries
built-in surfactant the generic would need added, so the exclusion systematically flatters the
cheaper product. Decision: keep the exclusion, but **state on-screen wherever a total appears**
when one product carries built-in surfactant and the other does not. An unstated bias in a
comparison tool is the failure; a stated one is a caveat.

**D-U — "prepare ahead, apply nothing" is not hands-free mode.** While Mason is unreachable the
build may continue writing and reviewing the next package, but **every live database change
still waits for his in-chat yes.** Autopilot is not armed by this decision and the 2026-07-13
hands-free exception is not invoked. Do not read D-U as pre-authorization.

**The other eight, briefly.** D-L typed data beats a later EPA lookup (difference flagged, never
overwritten) · D-M density trust order is SDS → label → supplier, with a self-measured value
outranking all three · D-N the entry screen is keyboard-driven save-and-advance, deliberate added
scope against 33–56 hours of owner typing · D-Q the receiving change ships as soon as it is
proven, made safe by the D-K escape hatch rather than by a staged rollout · D-R Mason assigns the
13 blank SKUs personally, no generated placeholders · D-S only admins approve a crew-proposed
brand into the permanent list · D-T a cancelled EPA registration warns loudly but never blocks
selling, because existing stock is commonly still legal to move · D-V the ~2026-09-18 comparison
target is real, and if it slips the thing protected is the quality of the Phase 2 rate review,
never the date.

**Proof accounts.** Mason directed that acceptance proofs run under his own account rather than
create a separate non-admin user. Because an admin session cannot reveal a missing column grant
(C-25), every migration package additionally records a direct `has_column_privilege` check per
new column. Neither half alone satisfies the verification standard.

---

## 2026-08-19 — Product data model: chemistry edits are admin-only; an unlisted brand never blocks receiving

**Source:** Mason's answers to two direct questions, 2026-08-19, during the product-data-model
build-planning session, after an independent Fable review flagged both as unresolved
(findings F-24 and F-7). Recorded as **D-J** and **D-K** in
`docs/plans/2026-08-19-product-data-model-BUILD-PLAN.md` §0.

**Decision D-J — who may edit chemistry.** Active ingredients, concentrations, and density are
**admin-write, all-read**. Sales reps and drivers can see the data and cannot change it. This is
the RLS policy on `active_ingredients`, `product_active_ingredients`, `ingredient_moa_codes`, and
the density columns; a builder does not get to infer the policy.

**Why.** Density drives scale weights and ingredients drive rebuild/comparison math, so a wrong
value here reaches a real mixer, not just a quote. The audit trail records who changed what
either way, but auditing is detection, not prevention. Mason accepted the slower data-entry path
(he enters the data personally — see the 33–56 hour estimate) in exchange for the narrower write
surface.

**Decision D-K — unlisted brand at receiving.** When a load arrives carrying a brand that is not
among the product's brand rows, the crew **types the brand name free-hand and completes
receiving immediately**. The typed name is captured on the receipt and lands in the
`product_label_drafts`-shaped review queue as a **proposed** brand. It is never written to the
permanent brand list unreviewed, and **receiving is never blocked**.

**Why.** The plan's first revision made brand selection strictly required once a spec had brand
rows, with the only relief being an admin-only global `app_settings` switch. That is a
dock-blocking failure: a truck arrives with a newly sourced brand, the crew cannot complete the
receipt, cannot add the brand, and cannot flip a global switch. Product would sit unreceived
until Mason or an admin was reachable. Mason chose the capture-and-review path over both the
blocking option and the looser option of letting crew create permanent brand rows outright — a
mistyped EPA number on a permanent row reaches customer paperwork.

**Operative rule.** Any later phase that touches receiving keeps the escape hatch: a required
field at the dock must always have a capture-and-review path, never a hard stop. Any later
surface that writes chemistry enforces admin-only, and machine-sourced data (EPA seeding, brand
name parsing, crew-typed brands) always lands as a proposal, never as a direct write.

---

## 2026-08-18 — CRX pins `autoCompactWindow` to 500,000; other repos keep the 200,000 global

**SUPERSEDED 2026-08-20 — the project pin was removed and must not be reintroduced; `/autocompact`
(user settings) now governs the threshold. The operative rule below is the opposite of current
practice. See the 2026-08-20 "The project no longer pins `autoCompactWindow`" entry above.**

**Source:** Mason's in-chat question and approval, 2026-08-18, during the product-data-model
planning session — *"Should we change our context limit for these long winded large planning
sessions?"*, then *"Yes add to crx manager."*

**Decision.** `.claude/settings.json` sets `"autoCompactWindow": 500000`. Mason's user-scope
`~/.claude/settings.json` keeps `200000`, so FarmRx and every other repo are unaffected. Settings
precedence is managed → CLI args → `.claude/settings.local.json` → `.claude/settings.json` →
`~/.claude/settings.json`, so the project value wins inside CRX without the global changing.

**Why.** CRX's long-horizon work — design planning, `whole-codebase-audit`, overnight hunts,
migration reviews — is exactly the work whose value comes from holding many details at once, and
compaction flattens them. The product-data-model session compacted mid-plan and lost detail that
had to be re-read from disk. Raising the threshold is **not** a general cost increase: the setting
does nothing until a session actually passes it, so short routine sessions are unchanged.

**Also set:** the same key in Mason's untracked `.claude/settings.local.json` in the main checkout,
so the change is live before this branch merges. Once merged, that local copy is redundant but
harmless (same value, higher precedence).

**Operative rule.** Do not "toggle" the compaction window per session, and do not reach for
`/autocompact` — it writes to **user** settings and would silently change every other project.
Change the CRX value in `.claude/settings.json`. A genuine one-off needs the
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` environment variable or the `--autocompact` CLI flag, both of
which are session-scoped. Valid range is 100,000–1,000,000.

---

## 2026-08-18 — Mission loops: cheaper-model delegation + hand off at the 25MB marathon cap

**Source:** Mason's in-chat approvals, 2026-08-18 — "ok lets do this, cap the marathon and make it
handoff after so long" and "can we automate this so i dont have to remembver" during the 30-day
usage/setup review, reaffirmed with "fix them all" after adversarial review of PR #416.

**Context.** The 30-day usage analysis attributed the bulk of the month's token spend (estimated at
roughly 40%) to a handful of marathon loop sessions — almost entirely premium-model re-reads of an
ever-growing conversation. The two habits that prevent it (delegate mechanical steps down-model;
hand off before a session becomes a marathon) previously relied on someone remembering them
mid-loop, which is exactly when nobody does.

**Decision.**

1. **Cheaper-model delegation is standing policy for mission loops.** Mechanical cycle steps
   (status checks, doc syncs, read sweeps, evidence gathering) may run on cheaper subagent models,
   *within the loop's existing structure* — it re-tiers work the loop already does; it never adds
   agents beyond a workflow's defined fan-out. Excluded, always: ledger writes and PROOF lines
   (the driver runs the decisive verification and records what it observed), money/RLS/migration
   judgment (never below the session model, and never below `sonnet`), and any reviewer's pinned
   model/effort.
2. **Handing off at the marathon cap is pre-authorized.** At 25MB of transcript a loop session
   finishes only the atomic step in flight, checkpoints its ledger, writes a handoff, continues in
   a fresh session, and winds down — without waiting for a fresh in-chat OK. The cap is enforced
   as advisory text by a global user-scope hook on Mason's machine
   (`~/.claude/hooks/session-size-sentinel.mjs`, soft 12MB / hard 25MB, firing on prompt submission
   and mid-turn after tool calls) plus a statusline flag; where the hook is absent the written cap
   in `.claude/commands/run-loop.md` binds on its own.

**What this does NOT authorize.** Nothing about a handoff widens authority: hard gates (push
approval, deploys, live migration applies, deletes) transfer unchanged to the successor session; a
lapsed or expired autopilot flag stays lapsed; the successor re-verifies the flag itself before any
gated action; and the driver role transferred by an orchestrator is exactly the role the mission
doc's Driver slot defined, no wider.

**Operative rule.** Every `/run-loop` launch obeys the Model & Context Budget section of
`.claude/commands/run-loop.md`. A capped session that keeps cycling is violating a settled decision,
not exercising judgment.

---

## 2026-08-17 — The per-session CHANGELOG entry becomes a per-session *ledger* entry

**Source:** Mason's in-chat agreement, 2026-08-17, after he asked whether the changelog entry was
"worth the effort to maintain or should that be removed."

**Decision.** Keep the written record, drop the requirement that it live in `docs/CHANGELOG.md`
specifically. The end-of-session reminder in `.claude/hooks/stop-wrap.mjs` now accepts the same
ledger set the HARD pre-commit guard (`scripts/check-ledger-update.mjs`) already accepts —
`docs/CHANGELOG.md`, any `docs/manual/*.md`, `agent-guardrails.md`, `migration-history.md`, or a
`docs/loops/` ledger — instead of demanding the CHANGELOG alone.

**Why.** Three things were wrong with the old rule. It **misfiled records**: a policy call belongs
in this file and a schema change in `migration-history.md`, but the reminder pushed both into the
CHANGELOG. It **churned the one file Mason actually reads**, turning it into a session diary rather
than a record of what changed and why it matters. And it cited a `CLAUDE.md` section — "Keeping Docs
In Sync" — that **no longer exists anywhere in the repo**; the live requirement has been the hard
guard for some time, so the soft layer was quoting a rule that had already been superseded.

**What this does NOT fix.** It was considered as relief for the `PR MERGE GATE` firing on docs-only
PRs, and measured against that: it is not. The gate scans the **whole content** of each changed
file, and every candidate ledger file already carries money identifiers from past entries
(`CHANGELOG.md` 142, `migration-history.md` 135, `KNOWN_ISSUES.md` 20, `agent-guardrails.md` 5,
this file 4). Any count above zero arms the gate, so no choice of ledger file avoids it. Only
changing the gate to scan **added lines** rather than whole files would — that is a change to a
money-safety guard and is deliberately left for its own separately-reviewed PR. See
`docs/reference/gotchas.md` and the 2026-08-17 CHANGELOG entry.

**Operative rule.** A session that lands commits must update **one** ledger file, chosen by what the
work was. Reach for `docs/CHANGELOG.md` for general work; do not force a policy or schema record
into it. `scripts/log-session.mjs` remains the scaffold for the CHANGELOG case only.
[Update 2026-09-26: general shipped work is now recorded as a new
`docs/changelog.d/<YYYY-MM-DD>-<slug>.md` file (`AGENTS.md`; `docs/changelog.d/README.md`), which
the pre-commit ledger guard prefers. `docs/CHANGELOG.md` is the older history.]

**Review round (PR #412).** CodeRabbit raised four findings against the first implementation and all
four were real. The substantive one was a bug introduced by this very change: the accepted set was
widened to a pattern list (any `docs/manual/*.md`, any `docs/loops/` ledger) while the on-disk
fallback still stat'd a *hardcoded five-file list*, so committing `OWNER_PLAYBOOK.md` or a loop
ledger — both valid — still produced a false "no ledger" warning. The fallback is gone; the check now
unions the working-tree status with the files in this session's commits, which covers the accepted
set by construction. Git rename records (`R old -> new`) are now normalized to the destination, the
reminder text lists every accepted destination, and the `log-session.mjs` header no longer claims the
hard guard fires on *every* commit — it fires on agent-surface and migration commits only.
Verified by running the hook against purpose-built git repositories: with the pre-fix hook, a
committed `OWNER_PLAYBOOK.md`, a committed `docs/loops/` ledger, and a rename into a ledger path each
produced a false warning; with the fixed hook all three are silent, and a genuinely unlogged session
still warns.

---

## 2026-08-16 — Any sales rep may draw down any customer's booking

**Source:** Mason's explicit in-chat answer, 2026-08-16, verbatim: "Any rep" — given after the
trade-off was put to him in plain English (owner-only tightens commission attribution and
accountability; any-rep keeps a booking fulfillable when the rep who took it is unavailable).

**Decision.** Draw-down is not restricted to the rep who created the quote. The parked migration
`20260813161614_restrict_draw_down_quote_owner.sql` does **not** ship its owner gate: the
`NOT_QUOTE_OWNER` check (`v_actor_role <> 'admin' AND v_quote.created_by IS DISTINCT FROM v_actor`)
is removed before that migration is rebuilt and applied.

**Operative rule.** Removing the owner gate removes *only* the owner gate. The other protections in
that migration are unaffected by this decision and still ship: the five `DRAW_DOWN_OWNER_GUARD_DRIFT`
preflights that refuse to run against an unexpected wrapper chain, overload set, implementation body
or wrapper ACL; `AUTH_REQUIRED` and `ACTOR_MISMATCH` (an unauthenticated or forged actor is
rejected); `INSUFFICIENT_ROLE` (the actor must resolve to `admin` or `sales_rep`); the soft-delete
exclusion (a `deleted_at` quote reads as "Quote not found"); and the `BOOKING_CLOSED` status gate
(only `sent` or `revised` quotes can be drawn down). Mason's basis was operational continuity in a
seasonal business, not a judgement that draw-down needs less protection — attribution and audit of
who drew a booking down are unchanged, because every draw is still logged against the acting user.

**Sequencing this implies.** That migration and PR #404's price-tier split both
`CREATE OR REPLACE` `_draw_down_quote_below_cost_impl_20260810`, and each pins the live
`md5(prosrc)` it expects, so whichever applies second fails its own drift preflight. Settled order:
**PR #404 first**, then the owner migration is rebuilt against #404's applied body. Do not re-derive
this ordering from scratch — it is a consequence of the md5 pin, not a preference.
[Update 2026-09-26: the owner migration was never rebuilt or applied and is not in the repository.
Its branch was marked for deletion after a live check confirmed its other protections
(`AUTH_REQUIRED`, `ACTOR_MISMATCH`, `INSUFFICIENT_ROLE`, the soft-delete exclusion, `BOOKING_CLOSED`)
had already landed through other migrations — see
`docs/audits/2026-09-01-no-pr-branch-disposition-plan.md` (removed 2026-10-28; listed in `docs/audits/2026-10-28-removed-finished-docs.md`). The decision itself (any rep) stands; the
sequencing above is moot.]

---

## 2026-08-16 — The draw-down price fix is the price-tier split, finally

**Source:** Mason's explicit in-chat confirmation, 2026-08-16, verbatim: "Yes settle it your right",
closing a conflict between two records — an earlier same-day "Option (a)" answer given to one
session, and the price-tier split chosen later the same day in a concurrent session.

**Decision.** The tier split (PR #404) is the answer of record. When a customer has booked the same
product at more than one price, the draw-down emits **one order line per booked price tier** rather
than one line at a quantity-weighted average price.

**Operative rule.** Do not reopen this as an averaging-plus-rounding problem. The split is preferred
precisely because it removes the average: with per-tier lines there is no derived per-unit figure
left to round, so the whole-cent guard can no longer reject a legitimate draw-down, and no line is
mispriced in either direction. The existing rounding of a line total *after* extension by quantity
stays exactly as it is — rounding a *unit* price before multiplying is what this fix eliminates, and
re-introducing it would move a line total by up to half a cent **per unit**. Background and the
measured worked example are in `docs/manual/KNOWN_ISSUES.md`.

**Implementation and structural guards.** Implemented by
`supabase/migrations/20260816120000_draw_down_split_order_lines_by_price_tier.sql`. Two guards stop
the average returning under another variable name: the migration's postflight refuses a body
containing the old averaging identifier, and `DRAW_ALLOCATION_MISMATCH` fails the draw closed if the
per-tier quantities stop summing to the requested quantity. `DRAW_ALLOCATION_MISMATCH` proves
*quantity* only — it is not a money assertion and must not be cited as one.

**Supersedes.** The opposite conclusion recorded on the local-only branch
`claude/known-issues-drawdown-defect` ("keep the exact line total, round only the stored unit
price"). That entry was written by a concurrent session, was never pushed and has no pull request;
it attributes a choice to Mason that he did not make. This log is authoritative. Its one genuinely
useful finding is preserved separately: the live ledger's ordering high-water must be read from the
`name` stamp, not `max(version)`.

---

## 2026-08-14 — One-time override: `20260812115238`'s order-line map is published in full

**Source:** Mason's explicit in-chat instruction, 2026-08-14, verbatim: "I don't care all the numbers
in my system arnt real or operational so do it all" — given after the trade-off was explained in
plain English (publishing puts 35 real order-line identifiers, prices and profit figures into a
permanently public Git history).

**Decision.** The recovered migration
`supabase/migrations/20260812115238_repair_historical_order_line_cents.sql` is committed
byte-for-byte as applied, including the 35-row approved preimage map that was withheld when the file
first landed. The redaction-era header note and the `APPROVED_SET_WITHHELD` guard — both added only
because the map had been emptied — are removed with it. The committed bytes are verified against the
live ledger: `statements[1]` of `supabase_migrations.schema_migrations` version `20260812154757`,
18,770 bytes, md5 `f31409684f7f01eee19042468f1e6998`, LF endings.

**Operative rule.** This override covers this one map and nothing else. The standing rule — no live
financial data, customer identifiers, or operational figures in the public repository — is unchanged
and still binds every other file, commit message, changelog entry and pull request. Do not cite this
entry as precedent for publishing any other live data; a fresh owner decision is required each time.
Mason's stated basis was that the data in this system is not real or operational, so the basis does
not carry to data that is.

**Related, and closed — not an open thread.** The live-ledger recovery exception this paragraph
once pointed to as pending on PR #403 is **not in force**: #403 was closed unmerged on 2026-08-25.
The full record (reasons, the manual recovery path to use instead, evidence link) is the 2026-08-25
"PR #403 closed" entry above. [Consolidated 2026-09-26: this paragraph duplicated that entry.]

**This override does not depend on #403.** Publishing `20260812115238` in full rests on Mason's own
explicit 2026-08-14 instruction recorded under **Source** above, and on the byte-for-byte match
against the live ledger recorded under **Decision** — a redacted file could not have been checked
against those ledger bytes at all. That reasoning is self-contained and is unaffected by #403's
closure.

---

## 2026-08-14 — Codex Supabase access is write-enabled by owner decision

**Source:** Mason's explicit in-chat approval, 2026-08-14 ("Readable write scope for codex let
it write"), after the risk was explained in plain English: the migration apply-guard proof
system gates only the Claude-side apply path, so Codex writes to production are not covered by
those repo hooks.

**Decision.** The tracked `.codex/config.toml` Supabase MCP entry declares `read_only=false`,
and the two guard assertions (`check-agent-workflows.mjs`, `check-agent-guidance.mjs`) pin the
new declared state instead of the old read-only claim. The 2026-08-10 KNOWN_ISSUES finding
about the dead OAuth grant vs the live `codex_apps/supabase` App is closed as a false-assurance
problem (the repo no longer claims Codex is read-only); the App's actual scope is controlled in
the Codex app's own connector settings, which only Mason can change.

**Operative rule.** Codex may hold write-capable Supabase access. The workflow default remains
"Codex builds migration files; a gated operator applies them" — AGENTS.md hard rules (no editing
applied migrations, RLS on new tables, idempotency, destructive-migration refusals, per-apply
approval outside armed hands-free runs) bind every agent regardless of connection scope. Do not
reintroduce a `read_only=true` assertion without a fresh owner decision.

---

## 2026-08-10 — Exact whole cents is the invariant; legacy numeric-dollar storage has a fail-closed approval gate

**Source:** Mason's explicit 2026-08-10 project instruction, following the bigint-cents evaluation
recorded in the 2026-08-09 changelog entry for canonical profit.

**Decision.** New money storage remains bigint cents, but established PostgreSQL `numeric` dollar
columns are not converted merely to satisfy the storage preference. PostgreSQL `numeric` is exact
decimal; converting an established cluster is a coordinated unit change across database functions
and UI readers, where one missed call site creates a 100x error. That storage type alone is not an
approved exception. A legacy column becomes an approved compatibility exception only after its
authoritative database arithmetic is verified as exact `numeric`, all existing values are verified
as finite whole cents, and an active finite whole-cent CHECK is present. Dirty or unconstrained
columns remain tracked findings and are not widened or rewritten without Mason's separate approval.

**Operative rule.** The invariant is exact whole cents, not a blind type conversion. New database
money columns use bigint cents. Legacy numeric-dollar storage may remain temporarily to avoid a
risky unit rewrite, but it is not approved or suppressible until exact PostgreSQL `numeric`
arithmetic, clean finite whole-cent values, and an active finite whole-cent CHECK are all verified.
Dirty or unconstrained columns stay visible as tracked debt. New or changed authoritative TypeScript money math must
parse decimal operands into integer cents before multiplying, dividing, rounding, or aggregating;
do not introduce binary floating-point rounding. Existing helpers that still use binary conversion
are migration work, not evidence that the old approach is acceptable. The server remains
authoritative for persisted values.

**The gate's "active finite whole-cent CHECK" is exactly this predicate.** Write it in full; the
constraint is named `<table>_<column>_whole_cents_chk`.

```sql
CHECK (col IS NULL OR (col = ROUND(col, 2) AND col > '-Infinity' AND col < 'Infinity'))
```

That is the **rounding form**, and it is what eight of the ten live constraints *whose name
contains* `whole_cents` use. That scoping matters: counted by shape rather than by name, live
carries **13** money-scale CHECKs, **11** of them rounding-form — the extra three are named
`*_cent_scale_chk` (see the correction further down). Two details, both read from live on
2026-08-19 UTC:

- On a `NOT NULL` column the `IS NULL` branch is redundant and may be omitted.
  `order_items_total_price_whole_cents_chk` is live as
  `CHECK (total_price = round(total_price, 2) AND total_price > '-Infinity' AND total_price <
  'Infinity')` and clears the gate.
- Within the rounding form, neither finiteness bound may be dropped. `round()` alone does not
  exclude `Infinity` or `NaN` in `numeric`, which is the whole reason both bounds are written.

**A second constraint shape exists live, and an earlier draft of this paragraph wrongly implied it
could not.** The two constraints on the purchase-order pair — which is **not** converted; the detail
block further down proves that from live — are live as:

```sql
-- purchase_orders_total_cost_whole_cents
CHECK (total_cost >= 0 AND total_cost = (total_cost_cents::numeric / 100.0))
-- purchase_order_items_unit_cost_whole_cents
CHECK (unit_cost >= 0 AND unit_cost = (unit_cost_cents::numeric / 100.0))
```

These carry **no** `round()` and **no** finiteness bounds. Call this the **mirror form**. Pinning
the numeric dollar column to `cents / 100.0` does make whole cents structural rather than asserted,
and `>= 0` additionally forbids negatives, which the rounding form permits. Two caveats that an
earlier draft of this paragraph left out, both of which change how it should be read:

- **It only enforces anything while the cents column is non-NULL.** `col = NULL` evaluates to NULL,
  and a NULL CHECK passes, so on a plain nullable `*_cents` column the mirror form **fails open** —
  it would silently admit fractional dollars. Live is safe from this only because both cents columns
  are `GENERATED ALWAYS`, so they are NULL exactly when the dollar column is. Copied onto a
  hand-written nullable cents column it would not be. Pair it with `NOT NULL`, or with a generated
  column.
- **Its stated precondition is met by zero live instances.** The earlier draft said the form is
  "available only where an *authoritative* `*_cents` bigint column exists — which is exactly the
  converted state the whole programme is aiming at", and called it the preferred shape "wherever
  conversion has happened". Both cents columns behind the only two live instances are
  `GENERATED ALWAYS AS (round(<numeric dollars> * 100))::bigint` — **derived mirrors, not
  authoritative stores**, exactly as the "Converted: no" block below states. So the form is
  currently a derived-mirror shape, and no conversion has happened anywhere on this schema for it to
  be preferred over.

**SETTLED 2026-08-19 — see the 2026-08-19 entry "The purchase-order 'mirror' CHECK clears the money
gate, as a closed two-column exception" (above this one in the log).** The question was whether
the mirror form clears the AGENTS.md gate: the gate's wording is "an active **finite** whole-cent
CHECK", the mirror form carries no finiteness clause of its own, and what rejects `NaN`/`Infinity`
here is the generated column's cast rather than the CHECK. It also does not follow the
`<table>_<column>_whole_cents_chk` naming this entry sets out. An earlier revision resolved this by
asserting "Both forms clear the gate", which was withdrawn as a **widening of a gate** that Mason
had not decided.

Mason decided it on 2026-08-19, after the cast argument was proven read-only against live: the two
purchase-order constraints **do** clear the gate, as a closed two-column exception, and the mirror
form is **not** a second approved shape. Read the 2026-08-19 entry for the probe results, the
reason an appended finiteness clause would be the wrong fix, and the operative rule. What was never
in question either way: a money column with **neither** shape does not clear the gate.

**Both halves are load-bearing — a `ROUND`-only constraint does NOT clear the gate.** PostgreSQL
`numeric` deliberately does not use IEEE-754 NaN semantics: so values stay sortable and indexable,
it treats `NaN` as equal to `NaN` and greater than every finite value. `'NaN' = ROUND('NaN', 2)` is
therefore TRUE, and a rounding-only check lets `NaN` straight through. The `< 'Infinity'` bound is
what rejects it. This is the single easiest way to believe a column is gated when it is not.

**Never add one as `NOT VALID` over a column that still holds dirty rows.** `NOT VALID` skips only
the initial table scan. A CHECK is re-evaluated against the whole new row on every subsequent
UPDATE, whatever column actually changed — so each legacy dirty row becomes permanently un-editable
and the damage is invisible until a user tries to edit an old record. Repair the data first, then
add the constraint `VALID` from the start.

**Where each audited column stands.** Verified read-only against the live database on 2026-08-11;
the dirty-row counts were re-measured 2026-08-18 and the constraint inventory 2026-08-19 — both
corrections are inline below, so do not read the 2026-08-11 date as covering the whole section.
The 2026-08-10 order-profit evaluation measured 12 order/quote/commission columns; those are the
only ones whose gate status is established. Other legacy dollar columns exist across the schema
(`payments.amount`, `commission_payments.total_amount`, `commission_payment_items.amount`, the
`products` price tiers, the `cost_history` snapshots and more). None of those are converted.
**Most, but not all, are unconstrained** — an earlier revision of this sentence said "none are
constrained", and live refutes it: `products.current_cost`, `order_items.price_per_unit` and
`quote_items.price_per_unit` each carry a validated rounding-form CHECK named
`*_cent_scale_chk`. Those three are why the live money-scale CHECK count is 13 rather than 10.
The unconstrained remainder is unapproved tracked debt under the rule above, not grandfathered.
Extending the programme to it is unstarted work.

> **`purchase_orders.total_cost` was listed in that sentence as unconverted *and* unconstrained
> until 2026-08-18. The "unconstrained" half was wrong; the "unconverted" half was right, and a
> correction written on 2026-08-18 overshot by claiming the column was converted. Both halves are
> restated here from live.** Read-only live check, 2026-08-19 UTC.
>
> **Constrained: yes.** `purchase_orders_total_cost_whole_cents` and
> `purchase_order_items_unit_cost_whole_cents` are present and validated, and each pins its numeric
> dollar column to `cents / 100.0`. Note the names end `_whole_cents`, not `_whole_cents_chk`.
> That is why they are **not** part of the count of 8 below: that count is the eight
> `*_whole_cents_chk` constraints on the twelve columns the 2026-08-10 evaluation measured, and
> these two columns were never in that set of twelve.
>
> **Converted: no.** `purchase_orders.total_cost_cents` and `purchase_order_items.unit_cost_cents`
> are `bigint`, and have been since `20260716183501_purchase_order_integer_cents` — 25 days before
> the 2026-08-10 evaluation. But `information_schema.columns` reports `is_generated = ALWAYS` for
> both: they are `GENERATED ALWAYS AS (round(<numeric dollars> * 100))` mirrors. The **numeric
> dollar column is the authoritative store and the bigint is derived from it**, which is the
> opposite of a conversion. `data_type = bigint` alone cannot tell the two apart; only
> `is_generated`/`generation_expression` can. (One useful side effect: the generation expression
> rejects non-finite input on its own — `round('NaN'::numeric * 100)::bigint` raises
> `cannot convert NaN to bigint`, and the Infinity case raises `cannot convert infinity to
> bigint` — so neither can ever reach the mirror column. Note that this cast, **not** the CHECK, is
> where finiteness is actually enforced here: both constraints read
> `CHECK (col >= 0 AND col = col_cents::numeric / 100.0)` and carry no explicit
> `> '-Infinity' AND < 'Infinity'` bound of their own.)
>
> **So these two columns are the same approved compatibility exception as `orders.total_cost`** —
> numeric-dollar authoritative storage, exact `numeric` math, clean whole-cent values, validated
> whole-cent CHECK — **not** completed conversions, and not tracked debt either. Converting them to
> authoritative bigint remains open work under the standing rule, exactly as it does for orders and
> quotes; nothing here closes that, and nothing here re-opens the 2026-08-10 decision.

**Gate satisfied — CHECK enforced (8):** `orders.total_cost`, `orders.total_profit`,
`order_items.total_price`, `order_items.profit`, `quotes.total_price`, `quotes.total_profit`,
`quote_items.total_price`, `quote_items.profit`. Seven of these were constrained on 2026-08-10;
`order_items.total_price` joined them on 2026-08-12 and is the row moved out of the table below.

**Gate NOT satisfied — no CHECK, therefore not an approved exception (4):**

| Column | Why deferred | Status |
|---|---|---|
| `quotes.total_cost` | holds 2 of 4 legacy fractional-cent rows | awaiting data repair |
| `commissions.commission_amount` | held 3 of 35 legacy fractional-cent rows **as measured 2026-08-10; live now reads 0** | see note below |
| `commissions.order_profit` | held 3 of 35 legacy fractional-cent rows **as measured 2026-08-10; live now reads 0** | see note below |
| `orders.total_price` | data is clean; `_update_order_items_impl` overwrites it with the raw un-rounded line sum, so constraining it would reject ordinary edits | blocked on fixing that writer |

Repairing the dirty values in the first three rows above — `quotes.total_cost`,
`commissions.commission_amount` and `commissions.order_profit` — rewrites stored money and needs
Mason's separate approval on its own migration; it is **not** covered by the 2026-08-10 decision.
(`orders.total_price`, the fourth row, has clean data and is blocked on a writer fix, not a
repair.) See the note directly below: two of those three now measure **0** dirty rows live, so
**the only column still carrying unrepaired dirty money is `quotes.total_cost`, at 2 rows** —
that, and not the three columns this paragraph names, is the whole of the open approval debt under
this entry.

> **The counts in the table above are the 2026-08-10 measurement and are stale as live state
> (read-only re-measure, 2026-08-18).** Live now returns `commissions.commission_amount` **0**,
> `commissions.order_profit` **0**, and only `quotes.total_cost` still **2**. The likely cause
> of the two commission columns reaching 0 is the migration carried on disk as
> `20260810235207_reconcile_pending_commission_snapshots`, which **is applied live** — though note
> the ledger holds it at *version* `20260810235207` under the *name*
> `20260810183629_reconcile_pending_commission_snapshots`, so the file was re-issued forward and
> the two stamps disagree; searching the ledger by the disk filename finds nothing. It rewrites
> `order_profit` and `commission_amount` on **pending** commissions to `ROUND(…, 2)`, which is
> exactly the repair shape. Recorded as the likely cause and not a proven one: it skips any
> commission already sitting in a payout batch, so it explains the observed 0 only if all three
> rows measured on 2026-08-10 were still pending, which is not re-derivable now. The **0 is
> measured; the attribution is inference** — do not restate it as settled provenance.
> `order_items.total_price`, which this table listed as a deferred column until 2026-08-18, also
> returns **0** — and it is no longer deferred at all:
> `20260812115238_repair_historical_order_line_cents` repaired those 35 lines with Mason's in-chat
> approval and added the validated CHECK `order_items_total_price_whole_cents_chk` in the same
> migration, which is why it now sits in the enforced list above. Leaving it in the deferred table
> told every later agent that an enforced money column was unapproved tracked debt. The 43 figure
> was also a sum of *column-values* across four columns, not four disjoint row sets — the two
> `commissions` counts are 3/35 each and may be the same 3 rows, so distinct dirty rows were
> 40–43, and that overlap can no longer be re-derived.
> Current figures and the enforced-vs-measured distinction live in `docs/manual/CURRENT_STATE.md`
> section 2. All eight `*_whole_cents_chk` constraints read `convalidated` on live (read-only,
> 2026-08-19 UTC). The **decision** recorded here still stands
> unchanged — the gate is exactly what it was; what moved is that one more column now passes it.

**Measured cost of the conversion that was declined** (live, 2026-08-10): 12 money columns, 46 live
functions naming them, 101 functions touching those tables, 17 non-test `src/` files. Dollars→cents
is a *unit* change and TypeScript sees `number` either way, so a single missed call site is a 100×
error rather than a penny. It cannot be staged — database and UI must flip together — and the
Supabase plan has no point-in-time recovery to roll back to.

**General mechanic this established:** a change that departs from a written hard rule can never pass
the adversarial review gate, because the reviewer is handed `AGENTS.md` as ground truth and will
correctly block. Amending the rule **in the same diff does not clear it either** — measured on
PR #371, where the original "red line bypassed" finding was replaced by a new HIGH objecting that
the diff amends the very rule its own migrations rely on. That objection is structurally correct.
Land the contract amendment as its own reviewed change first, then open the change that relies on it.

---

## 2026-08-09 — The order header is the canonical profit; line profit is derived to match it

**Source:** live measurement during the PR #354 takeover session, recorded in
`docs/manual/KNOWN_ISSUES.md` ("DECIDED 2026-08-09 — order header profit vs the sum of its own
lines") and history row 862. Mason answered the open question from the 2026-08-08 entry below.

**The question was** which stored copy of profit is canonical — `orders.total_profit`, or the sum of
`order_items.profit` — and which single rounding rule every writer uses.

**What measuring changed.** The disagreement is not a rounding artefact. `orders.total_profit` is
recomputed by a trigger on every write and is correct. `order_items.profit` is a **stored cache that
nothing refreshes**: change a product's cost or a line's quantity and the line keeps its old profit
indefinitely. 37 of 288 live line rows across 17 orders are stale, and most of the resulting gaps are
orders of magnitude larger than any rounding rule could produce. Exact figures are in the
access-controlled session record, not here — this repository is public.

**Decision.** The **order header is canonical.** Line profit is derived from the same inputs, using
one rule everywhere: round each line's revenue and each line's cost to whole cents, then subtract.
Rounding **per line** rather than rounding the sum is deliberate — it makes
`SUM(line profit) = header total_profit` hold *exactly*, by algebra rather than by coincidence.

**Operative rules:**
- `order_items.profit` is **derived, never authored.** No writer may set it independently; the
  canonical trigger owns it. A future writer that computes profit itself is a bug.
- Any writer that touches line revenue, cost, or quantity must let the profit derivation re-run.
  The trigger is scoped `BEFORE INSERT OR UPDATE OF total_price, profit, cost_per_unit,
  total_units_needed` for exactly this reason; narrowing that column list re-opens the stale cache.
- The header must sum **per-line rounded** revenue and cost. This supersedes the 2026-08-08 concern
  that per-line profit rounding could *widen* the header-vs-lines gap: it could, but only while the
  header still subtracted unrounded cost. It no longer does.
- `net_margin` stays a percentage and is deliberately excluded from whole-cent rounding.

**Implementation:** `20260809230500_single_canonical_line_profit.sql`, written and reviewed
2026-08-09 (both migration reviewers returned zero blockers) and **applied live 2026-08-09** as
Supabase ledger version `20260810000427`, with a post-apply live read confirming both function
bodies, the widened trigger, and unchanged row counts. **Forward-only — applying it moved no
live money.** Repairing the 37 already-stale lines is a **separate** decision that has NOT been
taken; its statement is deliberately commented out, because writing those rows would also round 11
of the 46 fractional-cent `order_items` rows that `20260809170800` is intentionally holding back.

**Explicitly still open, not covered by this decision:** `_update_order_items_impl`
(`20260617123503`) overwrites `orders.total_price` with the raw un-rounded line sum. The exactness
guarantee above is scoped to `total_profit` only.

## 2026-08-08 — Four foundation-ultra-review owner decisions settled

**Source:** `docs/audits/2026-08-08-foundation-ultra-review.md` §7. Mason answered all four in chat.

1. **Payment visibility (M1) — leave as is.** `payments_select` stays company-wide; it is not
   scoped down to the invoices a rep can already see. Do not re-open without a new business reason.
2. **Canonical rounding (M3) — round to two decimals (whole cents), half-up.** The largest pending
   commission resolves half-up to the nearest cent. `order_items.total_price` and
   `commissions.commission_amount` both round at this point, and a live invariant predicate should
   assert whole cents on both.
3. **`cancel_order` semantics (M4) — cancelling releases stock.** Mason's intent: a cancelled order
   must not hold stock. **Implementation note added 2026-08-08 after tracing the live chain — the
   audit overstated this.** Full cancel ALREADY releases prebooked stock and writes its `released`
   `inventory_transactions` row (confirmed live on ORD-2026-0330), and the `partially_fulfilled` path
   already handled both halves. Only `order_items.quantity_remaining` was genuinely stranded, and
   migration `20260809170600` zeroes exactly that (written as `20260808150200`; re-issued forward on
   2026-08-09 to clear the applied high-water mark). **Do NOT add a second stock-release path** — it
   would double-release inventory. The residual `quantity_prebooked = 36` on that product is March
   2026 historical drift (audit L2), not a cancellation defect.
4. **Negative inventory (L3) — the existing decision stands.** Keep the 19 negative
   `inventory.quantity_available` rows as they are; reconcile only from physical counts. No re-base
   scheduled. Revisit when a physical count happens.

**Operative rule:** decisions 2 and 3 imply forward migrations; both are unwritten as of this entry
and are parked alongside the two migrations named in the audit (restore the `batch_apply_prepayments`
actor guard, add a migration-ordering preflight guard). Decisions 1 and 4 are "no change" — an agent
proposing either change must cite a new reason, not re-derive the original one.

## 2026-08-07 — Governed Autonomous Software Factory REMOVED

**Decision (Mason, in chat — "release the stranglehold"; chose full removal over a rebuild):** remove
the factory entirely. It repeatedly locked up ordinary work — three fail-closed hooks ran on every tool
call and every prompt (one with a 120-second timeout), a job stuck at `needs-ticket-ok` blocked whole
categories of writes, and casual words like "factory" or "overnight" flipped governed state. Mason could
not operate it.

**What was removed:** all `scripts/factory*` code, the Factory Board, the three factory hooks on both
the Claude and Codex sides, the `factory:*` npm scripts, and every factory branch inside the surviving
guard hooks. The shared state directory `<git-common-dir>/crx-factory/` is archived, not deleted.

**Operative rule:** the ordinary safety net is unchanged and remains authoritative — GitHub `protect-main`
branch protection, PR + CodeRabbit review, exact-SHA `gpt-5.6-sol` proofs for risky diffs, and the
money/migration/bash-safety/RLS guards. Do not rebuild factory-style governance without Mason explicitly
asking; if autonomous batching is wanted later, design it around the existing `/ship` pipeline with
hooks that fail OPEN for coordination (never fail-closed on ordinary work). All factory entries below
this one are historical. [Update 2026-09-26: the safety-net list has since changed — risky-diff
proofs are now exact-SHA `gpt-6-sol` / `high` (2026-09-23 entry), and since the 2026-09-26
autonomous-landing entry every merge needs that Sol review last, CodeRabbit's APPROVED verdict on the
exact head, and green required checks; an unresolved `CHANGES_REQUESTED` still blocks. The
no-factory rule stands.]

---

## 2026-08-05 — Factory execution is bounded at three concurrent active lanes

**Decision (Mason, in chat — requested full-speed recovery and more than one job at a time):**
lift the one-lane pilot limit to at most three concurrent active Factory lanes. Only `building`,
`verifying`, and `in-review` consume a slot. Queued, expired-pending, parked, owner-review, and
terminal jobs stay visible without consuming capacity.

**Why:** an orphaned or parked job must not globally freeze unrelated work, while unlimited
parallelism would make repository custody, evidence attachment, and landing races harder to prove.
Three lanes provide bounded throughput with tested third-lane admission and fourth-lane refusal.

**Operative rule:** every active lane uses a separate clean linked worktree and keeps job-scoped
compare-and-swap protection for long-running evidence and owner decisions. Global pause/resume still
halts all lanes. Landing remains serialized to exactly one `approved-to-land` job, and every existing
push, merge, production, migration, live-data, secret, permission, and destructive-action gate remains
independently authoritative. No dangerous bypass may weaken those gates.

---

## 2026-08-01 — Factory retains exactly two touchpoints and coordination-only authority

**Decision (Mason, in chat — “yes so the 2x touch point rule”):** keep ordinary
Claude/Codex chat as the only owner input/approval surface and one read-only
Factory Board as the only owner output surface. Do not add Windows Hello, a PIN,
a standalone app, commands, forms, or a third interface.

**Security meaning:** chat-derived factory records coordinate and audit work;
they are not cryptographic authentication against arbitrary code already
running as Mason's Windows account. Factory state may only add restrictions to
ordinary reversible work already authorized by Mason's request and repository
policy. It may never grant or replace push, merge, CI, deployment, migration,
live-data, secret, permission, or destructive-action authority. Those existing
gates remain independently authoritative.

**Why:** the official Claude/Codex command-hook contract supplies ordinary JSON
on standard input and documents no platform-signed user-event token. Strong
same-account human authentication would require another owner ceremony, which
would violate the chosen two-touchpoint product rule.

---

## 2026-07-30 — AP period-close hardening stays bounded to three sibling mutators

**Decision (Mason, in-chat — approved the recommended separate hardening job):**
extend the shared/exclusive accounting-month protocol to
`record_vendor_payment`, `void_vendor_payment`, and `void_vendor_bill`, and
remove browser-role direct writes to `accounting_periods`. Keep authenticated
read access and the governed close/reopen RPCs.

**Why:** these three AP paths were the documented sibling residual from the
vendor-bill release and share one coherent date rule: payments use the payment
date; bill voids use the original bill date. Each preserves its existing
business-row locks, then takes the shared month lock, checks the period, and
mutates. Close takes the same month lock exclusively and does not lock AP rows,
so there is no lock cycle.

**Boundary:** do not add the month lock to `reopen_accounting_period` in this
slice. Reopen currently locks the period row first; adding a later month lock
would deadlock with close's month-lock-first order. The other financial
`check_period_open` callers remain a separate global protocol review and this
AP fix must not be described as covering them.

---

## 2026-07-30 — Period-close month lock spans the atomic close result

**Decision (Mason, in-chat — "I approve pushing all of this and migrating and making it live",
after the release packet and lock behavior were presented):** retain the transaction-scoped
exclusive accounting-month lock through the close upsert, summary construction, idempotency save,
and return. The five summary aggregates do not read `vendor_bills`; keeping the lock until commit
preserves one atomic close/result boundary, while vendor-bill writers wait under the calling
request's statement timeout. Do not switch to a releasable session lock or move result construction
outside the transaction without a new concurrency and failure-path proof.

**Tradeoff:** a close temporarily blocks vendor-bill create/update for that month through its
bounded reporting queries. This is an accepted close-time latency cost, not an invitation to widen
the protocol to unrelated writers.

---

## 2026-07-30 — Empty search_path is the narrow fully-qualified SECURITY DEFINER exception

**Decision (Mason, in-chat — "I approve pushing all of this and migrating and making it live",
after the governed release packet and rule change were presented):** `SECURITY DEFINER`
functions normally use `public, pg_temp`; an exactly empty `search_path` is allowed only for a
deliberately fully schema-qualified body with current source and migration-review proof.
`check_period_open(date)` is the first explicit exception.
**Why:** this exception is safe because every application relation reference is
schema-qualified and a separate live guard enforces that requirement. PostgreSQL still
searches `pg_temp` implicitly first with an empty path, so full qualification — not the
empty path alone — is the protection.
**What this forbids/implies:** never remove a function from the pg_temp contract silently;
move a reviewed exception to the exact-empty allowlist and keep every relation schema-qualified.

---

## 2026-07-30 — SETTLED: active adversarial review uses independent Sol/high sessions

**SUPERSEDED 2026-09-20 and 2026-09-23 — model choice replaced by the 2026-09-20 entry (iterating rounds on Luna at `xhigh`;
Sol at `high` only as the once-at-the-end gate on risky diffs) and the 2026-09-23 entry (the gate
now pins `gpt-6-sol`, not `gpt-5.6-sol`). Current IDs: `docs/reference/codex-model-tuning.md`; the
rule: `AGENTS.md` "Safety and Protected Delivery". The factory was removed 2026-08-07, and
CodeRabbit is no longer a required every-PR gate (2026-09-02). Still true: a proof must pin model and
effort and be bound to the exact reviewed bytes.**

**Decision (Mason, in chat):** Claude/Fable credits are nearly exhausted, so all active adversarial
review gates now use `gpt-5.6-sol` at high reasoning effort. Claude/Fable review remains available
only when Mason explicitly asks for it; it is not a mandatory factory, publication, migration, or
overnight gate.

**Why:** the independent check must remain hard and reproducible without consuming a second paid
review pool that is no longer reliably available. This deliberately accepts the limitation that the
builder and reviewer may share a model family. Independence now comes from a separate ephemeral,
read-only review process with user configuration and project hooks disabled, plus exact
base/SHA/content binding and deterministic fail-closed proof validation.

**Operative rule:** factory acceptance, risky push/merge proof, migration review, and unattended
review explicitly pin `model: gpt-5.6-sol` and `reasoning_effort: high`. A proof missing either value,
or not bound to the exact reviewed bytes, is invalid. CodeRabbit remains the broad every-PR review.

---

## 2026-07-28 — SETTLED: revoking anon EXECUTE ships in two halves, and the RLS role helpers are the risky half

**Decision (Mason, in-chat — "ok continue and make it all live please", after the two-half split and
the blast radius of part 2 were put to him explicitly):** Codex's draft
`20260728185827_revoke_anon_security_definer_execute.sql` revoked anon EXECUTE on 43 functions in
one file with one justification sentence copy-pasted 43 times. It is **split into two migrations
and two PRs** rather than shipped as one.

**Why:** the 43 are not one risk class. A `REVOKE EXECUTE` does not make a function quietly return
"no rows" — a caller that lacks the grant gets a hard `42501 permission denied for function`. RLS
policy expressions are evaluated **as the querying role**, so revoking a function that a policy
calls turns every affected table into an error for that role, not an empty result.

Read-only check against live `rhyzpcqhnizqbxphqdkr`:

- 30 anon-reachable tables carry **70 policies with audience `{public}`** — i.e. evaluated by
  `anon` — that call `is_admin()` (30 tables), `is_applicator()` (6) or `is_driver()` (1).
- `require_admin` and `require_admin_or_sales_rep` appear in **zero** table policies. The
  original worry that they were load-bearing in row rules is not borne out.
- The login page is **not** the victim: `src/App.tsx:185` puts every route except `login` inside
  `<ProtectedRoute>`, and the login page reads no RLS-protected table.

**What this forbids/implies:**

- **Part 1** (authored `20260728193000`, PR #262 — **applied live as ledger `20260728231350`**)
  revokes the **40 functions that appear in no policy at all**. Safe by construction — the grant
  cannot be load-bearing in a row rule that does not reference it. Within it, GROUP 2 (8 ungated
  `SECURITY DEFINER` callables, including the six `next_*_number()` allocators,
  `calculate_billing_splits` and `check_period_open`) was the actual live exposure: a logged-out
  visitor could call those.
- **Part 2** (authored `20260728193100`, PR #263 — **applied live as ledger `20260728233459`**)
  revokes only `is_admin()`, `is_applicator()`, `is_driver()`. It carried the whole blast radius
  and merged on its own evidence, chiefly the **`is_sales_rep()` precedent** — `anon` already
  lacked EXECUTE on it across 24 tables and production was fine, which was the closest thing to a
  live experiment available without applying anything. Borne out after the apply: `authenticated`
  and `service_role` retained EXECUTE on all three, and a logged-out production load rendered the
  sign-in page with no console errors and no `42501`.
- **`handle_new_user()` is never revoked**, in either half. It runs as the signup trigger.
- **Every REVOKE must name both `PUBLIC` and `anon`.** The two grants are independent, and
  removing either one alone leaves `anon` still able to execute. Supabase's `ALTER DEFAULT
  PRIVILEGES` grants `anon` EXECUTE *directly* on each new public function, so revoking only
  `PUBLIC` leaves that direct grant standing; revoking only `anon` leaves the access it inherits
  through `PUBLIC`. (Revoking `PUBLIC` on its own is not useless — it does remove the inherited
  access for roles that hold no direct grant — it simply does not achieve the goal here.) Only
  revoking both removes `anon`'s effective access.
- **Prove a revoke with `has_function_privilege(...)`, never a `proacl` scan.** `proacl` is NULL
  for default privileges, so a scan reports "no anon grant" on a function anon can call.
- The safe default when in doubt is to revoke **fewer** functions, not more.

Source: `docs/manual/KNOWN_ISSUES.md` §0c; proof in PR #262 and this PR (whole schema rebuilt
from zero in a throwaway container, all six post-baseline migrations replayed, 43/43 verified).

## 2026-07-25 — SETTLED: Opus 5 harness tuning; Hermes not adopted; Claude/Codex hook asymmetry is by design

**Decision (Mason, in-chat):** tune the harness for Claude Opus 5 and drop Hermes — "we don't use Hermes really." No third-agent contract, entry point, or hook adapter will be built.
**Why:** an Opus 5 review found the harness already close to Anthropic's guidance, with the gaps being things that were *missing* (no effort policy, no subagent budget, no length calibration) rather than things that were wrong.
**What this forbids/implies:**
- At the time, `CLAUDE.md` gained a **Model Tuning (Claude Opus 5)** section; on 2026-09-04 that guidance moved without weakening to `docs/reference/claude-model-tuning.md`. It covers concise responses, written-deliverable length calibration, a subagent budget capped at the fan-outs already defined in `.claude/workflows/`, and an effort mapping (`low` mechanical → `xhigh` foundation/migration review). The effort mapping is an unmeasured starting point; **never lower effort on a money/RLS/migration path to save tokens.**
- Redundant self-verification instructions are discouraged, but this **does not** relax `AGENTS.md`'s Verification and Closeout rules, the Codex cross-model gate, or the adversarial skeptics on money/RLS/migration paths — those are production-safety and independent-check mechanisms, not model self-checks.
- Review prompts must request every finding and filter later; never instruct a reviewer to "only report high-severity issues" or "be conservative" (Opus 5 obeys literally and reports less). **SETTLED (Mason, 2026-07-25) — bounded overnight sweeps are exempt.** `overnight-bug-hunt.js:51`, `money-inventory-hunt.js:52`, and `whole-codebase-audit.js:29` keep their 8–10 "most significant" caps; the per-run cost of uncapped fan-out outweighs the tail findings. Accepted trade-off: a low-ranked correctness bug can be dropped before the skeptic pass on those runs. The rule binds everywhere else — do not add a cap to any other review prompt.
- **SETTLED (Mason, 2026-07-25) — night hunt stays at `high`.** `money-inventory-hunt.js` pins `effort: 'high'` at `:293` and `:334`. It stays there until an effort sweep on real CRX tasks measures otherwise; nothing indicates `high` is currently failing, and `xhigh` costs more on the largest fan-out in the repo. The `xhigh` row of the mapping therefore does not reach those agents by design, not by oversight.
- `AGENTS.md` gains a scope paragraph (deliver what was asked, at the scope intended) applying to Claude and Codex alike.
- **The six-hook Claude/Codex divergence is deliberate at the wiring level, not a gap.** `scripts/agent-manifest-parity.mjs` declares and build-enforces it; Codex runs its own `.codex/hooks/production-action-guard.mjs` covering pushes, PR merges, and live actions. A new guard must be wired on both sides or declared in `CLAUDE_ONLY_HOOKS`/`CODEX_ONLY_HOOKS` with a reason. **Do not re-open the wiring** — but this does not mean the two guards are behaviorally equivalent; see the open item below.

**RESOLVED (P1, 2026-07-25, PR #228) — Codex merge guard bound to a stale local base.** Codex's independent review of PR #227 refuted the "equivalent guard" claim, and the refutation was verified in source. `.claude/hooks/pr-merge-guard.mjs` binds its proof to GitHub's current `baseRefOid`; `.codex/hooks/production-action-guard.mjs` never requests `baseRefOid`, resolves the base from local `origin/main`, and never fetches. On a stale checkout Codex can therefore clear a risky money/RLS/migration merge on a proof reviewed against a base the change will not land on. **RESOLVED 2026-07-25** (Mason approved as its own PR; the file is in the guard's own `PROTECTED_HARNESS_SOURCE` set, so it did not ride along on the documentation change). `resolvePullRequest()` now requests `baseRefOid`; `gatePullRequestMerge()` requires it for main-bound merges and passes it to `gateMainChange()` as the authoritative base. Two things follow that the original finding did not spell out: the **risk diff** is now computed against that base too (it previously used the literal `origin/main` ref, so a stale local base could misclassify a risky diff as ordinary and skip the proof requirement entirely), and a base GitHub reports but the checkout lacks **fails closed** with `git fetch origin main` guidance rather than an opaque git error. `baseRefOid` is deliberately NOT required in `resolvePullRequest()` itself — that would fail-close PRs targeting non-`main` branches, which the gate does not cover.

**Second Codex P1 on the fix itself (2026-07-25), also confirmed and fixed:** binding the diff to `baseSha` is not enough, because `git diff A...B` is three-dot — `merge-base(A,B)..B`. When a PR head is BEHIND the real base, `staleBase...head` and `githubBase...head` produce **byte-identical** diffs (verified empirically), so base-only commits stay invisible to the risk classifier, and `run-claude-review.mjs --scope base-main` hands Claude the same merge-base patch. A risky merge could therefore land base changes no review ever saw. **Operative rule:** for risky main-bound merges the guard now requires `baseSha` to be an ancestor of `headSha` and fails closed with "update the branch" guidance otherwise — GitHub branch protection does not require up-to-date heads, so the guard enforces it. This ancestry requirement is what makes the base-binding meaningful; do not remove one without the other.

**Third Codex finding (P2, 2026-07-25), also confirmed and fixed:** `scripts/run-claude-review.mjs` derives `base_sha` from **local** `origin/main` (`baseSha = rev-parse origin/main`) and never fetches. So when a head contains GitHub's base but the local ref is stale — e.g. the branch was fetched but `main` was not — ancestry passes, the gate demands a proof naming GitHub's base, and the wrapper mints one naming the stale base: **every retry rejected, with no escape from following the printed instructions.** The proof guidance now leads with `git fetch origin main` whenever it is gating against an authoritative base. **Operative rule:** if the wrapper's base resolution ever changes, re-check this guidance — the guard's expected base and the wrapper's recorded base must agree or the gate deadlocks. Regression tests in `.codex/hooks/production-action-guard.test.mjs` drive real git repos through all five paths: stale-bound proof denied, risky head behind base denied, head updated to contain base allowed, unfetched base denied, missing `baseRefOid` denied.

Source: `docs/research/2026-07-25-opus5-harness-review.md` §1.1a. (Two corrections are recorded there: the first draft wrongly called the hook wiring a BLOCKER, and the first correction wrongly called the two guards equivalent. The cross-model gate caught the second — which is the gate working as designed.)

## 2026-07-22 — SETTLED: Codex plans, then proceeds; progress must expose remaining work

**Decision (Mason, in-chat):** a request to Codex to build, fix, finish, audit, or handle a CRX task authorizes its ordinary reversible local work; for substantial work, Codex states the plain-English goal, definition of done, plan, and expected files/systems, then begins without a second approval or "Should I continue?" while a safe in-scope step exists. Claude's existing plan-approval workflow is unchanged.
**Why:** sessions were stopping after plans and obscuring forward movement, remaining work, and the next action.
**What this forbids/implies:** keep a visible completed/current/remaining plan and use `PROGRESS` / `DONE` / `NOW` / `REMAINING` / `NEEDS MASON`; close with `COMPLETE` / `READY FOR APPROVAL` / `BLOCKED` / `PARTIAL`, work remaining, proof, and one next step. Investigate/reroute blocked lanes; stop only at the contract's live/destructive/outward-facing gates, a material owner choice, or exhausted safe progress; finish safe preparation and consolidate any question. Never call work complete while required work remains.

## 2026-07-19 — SETTLED: split-billing v1 edge-case policy — per-child commissions (no job-level clamp) + no extra job-less double-submit guard

**Decision (Mason, 2026-07-19, two calls):**

1. **Commissions on Option-B splits stay per-child, mirroring the live model — NO job-level clamp
   in v1.** Because each co-owner is priced at their own tier, an operator who deliberately
   overrides one co-owner BELOW cost creates a child with negative profit; the app's standing
   "commissions never go negative" rule then means total split commissions can exceed 
   commission-on-whole-job-profit (worked example: 50/50, A tier $15 → +$250 profit → $25
   commission; B overridden to $8 vs $10 cost → −$100 profit → $0; rep gets $25 where a single
   invoice would have paid $15). Mason accepted this for v1: the case requires a deliberate
   below-cost override (with a stored override reason), the exposure is capped by that deliberate
   loss, and commissions are human-reviewed at payout-batch time. **Operative rule:** do NOT add
   job-level commission netting/clamping to `save_field_app_split_invoice`; if a real below-cost
   split ever appears in a payout, build the job-level cap then as its own proven change.

2. **Job-less splits get NO extra double-submit exclusivity guard in v1** (two tabs could each
   bill a job-less split — same exposure as the rest of the app's non-job invoicing). Job-backed
   splits are already protected by the #E source-job consume guard. **Operative rule:** accept
   live parity; do not bolt an idempotency/exclusivity scheme onto the job-less path for v1.

Context: these were the last two open owner-decisions from the Fable adversarial review of the
then-parked per-line split-billing build (PR #164, at the time flag OFF and migrations not applied),
whose go-live was expected to gate on a CLEAN Codex round-6 verdict (~2026-07-24) + Mason's review.
**Superseded by events:** PR #164 merged 2026-07-21, its three migrations are applied live, and
`per_line_split_billing_enabled` was set to `true` the same day. Current status:
`docs/manual/KNOWN_ISSUES.md` §0.

## 2026-07-17 — SETTLED: split-billing model = per-line custom splits on the FIELD-APP path; order-side engine retired later

**Decision (Mason, 2026-07-17):** the app's real split-billing model is **per-line-item custom
splits at the field-application-invoice stage** — default each line from field ownership
(`field_billing_defaults`), adjust who-pays-what and one-off prices in the UNPOSTED draft, post =
the actual invoice, and **unpost stays reversible** (edit-then-repost, with an append-only post
snapshot). This **refines the 2026-06-17 "splits are order-side" decision below**: the FIELD-APP
path (`field_app_locations` → `invoice_shares`, one child invoice per customer) is the surface we
build on; the order-side engine (`order_shares` / `order_item_field_allocations` /
`create_split_invoices_from_order`) is **unproven (0 live rows), NOT dead — retire it LATER** in a
separate cleanup after confirming zero real executions, and `order_line_allocations` (dead twin,
only ever DELETEd) can't be dropped standalone until `_update_order_items_impl`'s delete refs go.
*(Superseded 2026-10-15 for orders and deliveries: Mason requires order and delivery split billing now, so the "do not extend the order-side engine" part of the rule below is historical for that work. See the 2026-10-15 Goals 2 and 3 entry.)*
**Operative rule:** new split-billing work targets the field-app path; do not extend or newly
depend on the order-side engine; the full build spec (3 advisor passes — gpt-5.6-terra design +
xhigh plan-review, claude-fable-5 money-math) is `docs/plans/per-line-item-split-billing-spec-2026-07-17.md`.
Money math is pinned there (half-away-from-zero, one shared numeric preview+post engine,
`amount_cents` display-authoritative, post-time SUM assertions, group total is reporting-only not a
5th balance lever). *(Status at the time of this decision: **not built**, to be built in Codex the
following week with the §6.1 baseline real-billing cycle first. It has since been built and shipped —
PR #164, merged 2026-07-21, live with the flag ON; see `docs/manual/KNOWN_ISSUES.md` §0.)*

## 2026-07-17 — SETTLED: CodeRabbit is the standing every-PR AI reviewer; FarmRx made public

**Decision (Mason, 2026-07-17):** enable CodeRabbit (AI PR reviewer) on both public repos and
fold it into the landing flow. `CRX_Manager_V1.0` was already public; `FarmRx` was flipped
**private → public** this session at Mason's explicit request (full 76-commit history was
secret-scanned clean first — no `.env` ever committed, no service-role keys / tokens / passwords;
only publishable + VAPID public keys in code; customer data lives in FarmRx's separate Supabase
project behind RLS, not the repo). Each repo carries a `.coderabbit.yaml` on `main` whose
`path_instructions` mirror that repo's hard rules; the file overrides CodeRabbit's dashboard
settings. CodeRabbit is **free for public repos**, so the account's Pro Plus trial is irrelevant
to cost.

**Enforcement choice (Mason picked "process now, hard-block soon"):** the landing flow now
includes reading CodeRabbit's review and fixing any real issue before merge (advisory — it does
not block; nitpicks may be dismissed with a reason). CodeRabbit is the broad every-PR pass;
the Codex cross-model proof stays the hard gate for money/RLS/migration diffs — both run.
Operative rule: after CI/Vercel go green, do not merge until CodeRabbit has posted its review and
its real findings are resolved. **Follow-up (open):** add a merge-blocking required status check
for CodeRabbit to the `protect-main` ruleset once its exact check name is confirmed on a live PR.
(Source: AGENTS.md "Standing CodeRabbit review policy"; PR #160 landed the CRX config; FarmRx
config commit 943e5688.) [Update 2026-09-26: that follow-up is reversed, not open — on 2026-09-02
Mason chose to keep CodeRabbit running but stop letting it block a merge, and the ruleset carries no
CodeRabbit check. That removed the GitHub approval/check requirement only: the landing path in
`.claude/commands/ship.md` still requires the `ready-for-coderabbit` review of the frozen head, and
since the 2026-09-26 autonomous-landing entry the merge gates again require CodeRabbit's APPROVED
verdict on the exact head. Automatic reviews were turned off on 2026-08-28 (frozen candidates only). The
"Standing CodeRabbit review policy" section no longer exists in `AGENTS.md`.]

## 2026-07-17 — SETTLED: save_customer edits are assigned-rep-or-admin only (no office-manager carve-out)

**Superseded 2026-10-13** by "Sales reps work with ANY customer" (Mason): any active rep edits any customer; reassignment stays admin-only (`REP_CANNOT_REASSIGN`), a new customer stays self-assigned (`REP_MUST_SELF_ASSIGN`), and the commission split stays admin-or-assigned-rep. Kept below as history.

**Decision (Mason, 2026-07-17, relayed from the CRM loop session):** customer master-record
edits through the `save_customer` SECDEF RPC are RESTRICTED to admins (any customer) and the
assigned sales rep (`customers.assigned_sales_rep = auth.uid()` only). No office-manager
carve-out, no sensitive-field-only scoping. This closes the 2026-07-16 Codex gauntlet finding
that the RPC's role-only gate let any active sales rep edit any customer (credit limit,
finance-charge settings, commission split) in bypass of the assigned-rep-only `customers_update`
RLS policy. Grounding: rep SELECT was already assignment-scoped, and the activity feed shows no
rep has ever edited a customer — the restriction changes no real workflow.
Operative rule: the in-body gates (`NOT_CUSTOMER_OWNER` / `REP_CANNOT_REASSIGN` /
`REP_MUST_SELF_ASSIGN`) in migration `20260717123000_save_customer_ownership_enforcement.sql`
mirror the customers RLS policies; keep function-body authorization and RLS in lockstep if
either changes. APPLIED LIVE 2026-07-17 (ledger version 20260717123000) under Mason's
in-chat OK; post-apply live probe confirmed a rep is denied editing a non-assigned customer.
(Source: branch `claude/amazing-ptolemy-9e7e0a`; migration-history row 734.)

## 2026-07-17 — SETTLED (Mason, in-chat): five CRM owner decisions

**Decisions (Mason, in-chat, 2026-07-17 morning):**
1. **save_customer authorization:** restrict edits to the assigned sales rep + admins. No
   office-manager carve-out. (Relayed to the fix session working the pre-existing gap.)
   **Superseded 2026-10-13:** any active rep edits any customer (see the 2026-10-13 entry).
2. **Grower crops:** crops are SELECTED and assigned per customer (a controlled list on the
   customer record) — NOT derived from field crop-history. Supersedes the parked
   "crop source of truth" question. Shipping as `customers.crops text[]` + UI chips + call-list filter.
3. **Prep-card top products:** show BOTH rankings — highest revenue AND highest volume
   (volume = per-product quantity, unit always displayed; cross-product raw-quantity caveat noted in SQL).
4. **AI disclosure wording:** default confirmed ("this call may be recorded" + AI self-identifies).
   Final sign-off still happens at voice-vendor go-live.
5. **Transcript retention: 15 months.** Purge mechanism gets built in Phase 5; retention_expires_at
   semantics = occurred_at + 15 months.

## 2026-07-17 — SETTLED: CRM read-aggregates are assignment-scoped (wider than row-level invoice RLS)

**Superseded 2026-10-13** by "Sales reps work with ANY customer" (Mason): the per-customer readers (statement, year-end, prep card, lapsed products, purchase summary) open to every active rep for every customer. The call lists and `get_rep_customer_purchase_flags` stay assignment-based, as a rep's own work queue rather than an access gate. Kept below as history.

**Decision (loop orchestration under Mason's pre-authorized run; pattern inherited from
`get_customer_statement`):** the CRM purchase-intelligence and call-list SECDEF RPCs scope by
CUSTOMER ASSIGNMENT — an assigned rep sees their customer's full financial aggregates (revenue,
prepay, AR, top products) even where row-level `invoices_select` would only show them invoices
they personally wrote. Rationale: "the assigned rep owns the relationship" is the CRM's core
model, and the same widening already existed in `get_customer_statement`. Never cross-customer.
Operative rule: new CRM read RPCs follow assignment scoping; do not re-litigate per-RPC.
(Flagged by the final-gauntlet system RLS review 2026-07-17; source: loop ledger.)

## 2026-07-17 — CRM call-list filters: tier shipped client-side; crop parked as owner decision

**Decision:** the Phase-3 mission text listed rep/tier/crop/last-contact filters. Rep + tier +
last-contact shipped; CROP is parked for Mason because "what a grower grows" has no single source
of truth (field crop-history vs notes) — that's a business-data decision, not a build detail.
Operative rule: don't add a crop filter until Mason picks the source; tier lookups are
client-side against `customers.assigned_tier` (no RPC payload change needed).
(Sol 3.G rounds 1-2; source: loop ledger "Scope decisions".)

---

## 2026-07-13 — SETTLED: pre-authorized runs may apply live migrations without a per-migration in-chat OK

**Decision (Mason, in-chat, 2026-07-13):** the migration-apply approval question flagged on
2026-07-13 is settled as option (b), with a hard carve-out. A live migration apply is authorized
when BOTH hold:

1. **The hard proof gate passes (never loosens):** a fresh same-session migration-apply-guard
   proof (rls-security-reviewer + migration-drift-reviewer), plus a real Codex verdict this
   session for any SQL/RLS/money change.
2. **Mason authorized the run**, in one of two forms:
   - his in-chat OK in the current conversation (the default whenever he is present), or
   - a **pre-authorized hands-free run**: Mason explicitly asked for the run and autopilot is
     armed (`node .claude/hooks/autopilot-arm.mjs --hours N`) — the unexpired armed flag is the
     durable record of that authorization. No per-migration in-chat OK is needed during such a run.

**Never autonomous, even in an armed run:** destructive migrations — apply-time DROP TABLE,
DROP COLUMN, TRUNCATE, or ANY top-level DELETE FROM (deliberately no table allowlist; deleted
data has no one-click rollback on the free Supabase plan — no PITR) — plus edge-function
deploys, data deletion outside migrations, and secrets/auth/permission changes. Those always
park for Mason's fresh in-chat yes. The dedicated read-only bug-hunt loop (`loop-guard.mjs`
worktrees) stays read-only by design — this decision does not touch it.

**Hard enforcement (same day, hardened across two Codex adversarial rounds):**
`migration-apply-guard.mjs` recognizes three states. Flag absent → interactive rules. Flag
ACTIVE → hands-free rules: destructive migrations refused outright (default-keep SQL
classifier — DROP TABLE/SCHEMA/TYPE/DOMAIN, DROP [COLUMN], TRUNCATE, any top-level DELETE,
MERGE; function bodies exempt, DO blocks always visible); non-destructive applies additionally
require BOTH a hash-bound reviewer proof (`queryHash` exactly matching the transmitted SQL)
AND a hash-bound Codex proof (`codex-review-mig-<name>.json`: matching `queryHash`, passing
`verdict`, fresh `timestamp`). Flag exists but EXPIRED/malformed → the authorization has
LAPSED: ALL applies are blocked (fail closed) until Mason re-arms or disarms in person
(`autopilot-arm.mjs --off` deletes the flag). The proof files remain self-attested —
an honest-mistake net, not malicious-agent proof (documented residual, KNOWN_ISSUES §4b).

**Why:** Mason wants overnight loops to run genuinely hands-free; the proof gate is the real
(hard, adversarial, same-session) safety layer, and the armed-autopilot flag makes his
pre-authorization explicit and expiring rather than an assumed standing blessing.

**What this forbids/implies:** never apply on a stale or prior-session proof; never treat a
past run's arming as covering a new run; an interactive session with Mason present still asks
in chat; destructive migrations always stop regardless of arming.

---

## 2026-07-13 — SUPERSEDED (was "SETTLED & ACTIVE"): Codex standing push/merge authorization (mirror of Claude's) — not the live-migration entry

**SUPERSEDED 2026-07-30 and 2026-08-14 — kept as history; for the 2026-07-13 live-migration rule,
read the entry directly above this one (itself superseded by the 2026-09-26 autonomous-landing
entry).** What changed: (1) a risky
main-bound diff no longer needs a Claude review or `.claude/session-state/claude-review-push.json` —
the Codex production guard (`.codex/hooks/production-action-guard.mjs`) instead demands an exact-SHA
Sol proof from `scripts/write-codex-push-proof.mjs` (switched to Sol by the 2026-07-30 entry; now
`gpt-6-sol` / `high` per the 2026-09-23 entry). (2) Codex's Supabase access is write-enabled (the
2026-08-14 entry), not read-only. (3) The follow-up below is done: the `protect-main` ruleset now
requires `Vercel`, `Lint, Type Check, Test, Build`, and `SQL Migration Validation`, and the classic
branch protection on `main` also requires the two CI checks and that branches be up to date. (4) The
2026-09-26 autonomous-landing entry now governs when an agent may merge. Still true: nobody pushes directly to `main`; Codex lands ordinary work through
branch → PR → green checks → merge, and the unchanged boundaries (no force-push, no deleting `main`)
stand.

**Status: ACTIVE since 2026-07-14** — merged to `main` via PR #114 (harness through review round 4) and PR #118 (round-5 hardening delta), both through the `protect-main` ruleset with Mason's explicit approval. Mason authorized the design 2026-07-13, approved the GitHub protection change, and approved the merge; the final branch passed 5 adversarial Codex rounds and 4 Claude rounds. GitHub requires a pull request plus a passing **Vercel** status check (ruleset verified via the rulesets API), applies the rule to administrators, and disables force-push/deletion — so **direct pushes to `main` no longer exist for anyone**; all agents land work via branch → PR → green checks → merge. Follow-up for Mason: add the CI checks now confirmed on PR #118 — "Lint, Type Check, Test, Build" and "SQL Migration Validation" — as required checks in the ruleset ("E2E Smoke Tests" reports as skipped on docs-only PRs, so add it only if skipped counts as passing is acceptable), and enable "require branches to be up to date". Claude round 4 proved that repository-owned hooks cannot be the sole security boundary when the same local agent can edit files and spawn arbitrary processes; guard hooks, CI, Husky, and the review wrapper are classified as risky so self-modifications cannot avoid second-model review.

**Proposed decision:** Codex may push or merge ordinary reversible code to `main` once the full green pipeline passes. A main-bound diff classified as risky by the shared `.claude/hooks/codex-push-lib.mjs` path/content rules additionally requires a real Claude review of that exact commit in the current session and a fresh SHA-bound proof at `.claude/session-state/claude-review-push.json`. The Codex production guard applies this rule to direct pushes, `git -C` forms, `gh pr merge`, and GitHub MCP merge tools, and fails closed when it cannot verify the ref, diff, PR target, or proof.

**Review hardening:** force intent is checked before target/diff classification and denied for every branch (`--force`, `-f`, `--force-with-lease`, combined short flags, or `+` refspecs); bulk modes (`--all`, `--branches`, `--mirror`, `--prune`) are denied. Both agents recognize `git`/`git.exe`/quoted executable paths, resolve `git -C`, inspect every push in a chained command, use the hook payload/tool working directory, reject shell directory or `GIT_DIR`/`GIT_WORK_TREE` context changes, and fail closed when refs/diffs cannot be inspected. Server-side merge routes (`gh pr merge`, relative/full-URL `gh api .../pulls/<n>/merge`, and GitHub MCP merge tools) must report `mergeStateStatus=CLEAN` and a non-empty rollup with every check completed in an accepted green state before the risk/proof gate can allow them. GraphQL merges and unrecognized GitHub API/tool writes deny closed. Only a successful real `run-claude-review.mjs --scope base-main` run using the absolute installed Claude Code binary with `shell:false` and exactly one terminal `FINAL_VERDICT` can write the Claude proof; the standalone verdict writer was removed, the wrapper is covered by the ledger guard, and recognized direct tool/shell proof access plus contiguous/split interactive entry into the proof directory is denied for both agents.

**Unchanged boundaries:** this grant never covers deleting `main`, force-pushing, live migrations or data writes, edge-function deploys, secrets/auth/permission changes, direct GitHub writes that bypass Husky, or bypassing the reviewed push path. Codex's Supabase access remains strictly read-only: `execute_sql` rejects multiple statements and every custom/application function call, including mutating RPCs invoked through `SELECT`. Repository-scoped `node_repl` and Node eval/print modes are denied because they can launch uninspected write processes. The initial harness branch may only be pushed to its feature branch. Local hooks are deterministic honest-agent guardrails, not a cryptographic sandbox; GitHub branch protection is the external hard boundary and must require a pull request plus passing checks before this grant can activate.

**Why:** Mason wants the same momentum for either primary coding agent, while preserving a deterministic second-model gate on money, database, security, and other high-blast-radius changes.

---

## 2026-07-12/13 — Backup strategy: weekly off-site + weekly in-DB snapshot

**Decision:** Two independent weekly backups run: an encrypted `pg_dump` pushed to the private
GitHub repo `masonwells1/CRX_Backups` (GitHub Action), and a same-database `pg_cron` snapshot
into a `backup_snapshots` table (migration `20260713050000`), pruned only on full success.
**Why:** Supabase's org plan is FREE, which has no PITR (point-in-time recovery) — these two
jobs are the only recovery path if data is lost or corrupted.
**What this forbids/implies:** don't assume PITR exists. Don't prune/trim `backup_snapshots`
on a partial run. Treat the off-site copy as the disaster-recovery copy (same-DB snapshot
doesn't survive a DB-level disaster).

---

## 2026-07-10 — Live migration apply is hands-free, gated by the apply-guard proof

[Update 2026-09-27: superseded by the 2026-09-26 autonomous-landing entry. An agent now applies a
NON-destructive migration itself, in any session, once its PR has CodeRabbit's APPROVED verdict on
the final head, a clean exact-SHA Sol review and green checks, through this entry's proof gate (both
reviewer proofs and a fresh content-bound Sol proof). A destructive, data-overwriting or
access-widening migration still waits for Mason (`AGENTS.md` › Safety and Protected Delivery).]

**Decision:** Applying a live migration no longer needs an in-chat approval popup, but it is
still hard-gated: an agent may only call `apply_migration` after producing a fresh
migration-apply-guard proof file (this session's reviewer verdict), and SQL/RLS/money/edge-fn
changes require an actual Codex review verdict this session first.
**Why:** Mason wants momentum on reversible work without a popup for every migration, but a
live-DB apply is irreversible enough to need a real, current, adversarial second look — not a
rubber-stamp.
**What this forbids/implies:** never apply a live migration on a stale or "prior session"
verdict; the proof file must be generated in the current session. In an ordinary interactive
session, still get Mason's in-chat OK — the proof gate is a floor, not a substitute for his
authorization. (The wording ambiguity about pre-authorized loops is SETTLED — see the
2026-07-13 "pre-authorized runs may apply live migrations" entry above: armed autopilot + proof gate
suffices in a hands-free run.)

---

## ~2026-07-10 — Business time is America/Chicago; the live DB and pg_cron run UTC

**Decision:** All business-day logic (billing dates, "today" dashboards, cron schedules) must
convert explicitly from UTC to America/Chicago; never treat the database clock as local time.
**Why:** this bit twice on 2026-07-10 — date boundaries computed off the DB's UTC clock put
late-evening activity on the wrong business day. (Source: session memory — the fix pattern is
visible in the workflow-waves cron migrations; verify before relying.)
**What this forbids/implies:** any new query, RPC, or cron job that groups or filters by
business date must apply the timezone conversion explicitly; a bare `now()::date` on the live
DB is a bug.

---

## 2026-07-05 / 2026-07-11 — Migration/SQL/deploy permission prompts removed; hooks are the gate

**Decision:** In-chat approval popups for migrations, SQL execution, and edge-function deploys
were removed (commit `97f7bf94`, 2026-07-05) and the removal was reinforced (commit `9e3e8f10`,
2026-07-11) after tracked `settings.json` kept resurrecting the prompts in fresh worktrees.
**Why:** HARD guards (hooks that actually block) are more reliable safety than a SOFT prose
rule or a popup an agent can talk past — see AGENTS.md's HARD-vs-SOFT principle.
**What this forbids/implies:** don't re-add approval popups for these actions; if a fresh
worktree shows prompts again, that's the known `settings.json` gotcha, not a policy reversal —
fix the hook/settings file instead. [Update 2026-09-26: no longer true for edge-function deploys.
`.claude/settings.json` puts them back behind `ask` (`supabase functions deploy` and the
`deploy_edge_function` MCP tools), which the 2026-08-25 PR #432 entry explains is a denial under
`dontAsk`, and `AGENTS.md` requires Mason's explicit approval before any Edge Function deploy.]

---

## ~2026-06-30 — New SECURITY DEFINER functions must explicitly revoke anon

**Decision:** Every new `SECURITY DEFINER` function must `REVOKE EXECUTE ... FROM PUBLIC` and
then explicitly `REVOKE ... FROM anon` — `REVOKE FROM PUBLIC` alone does not de-anonymize a
function that was separately granted to `anon`.
**Why:** repeated bug-hunt cycles (e.g. migration `20260713040000_revoke_anon_trigger_fn_exec`,
migration `20260616122108_revoke_execute_order_shares_guard_fn`) found SECDEF functions still
callable by the anonymous role after only a PUBLIC revoke.
**What this forbids/implies:** a migration that adds a SECDEF function and revokes only
PUBLIC is incomplete; always add the explicit anon revoke in the same migration.

---

## ~2026-06-28 — Internal-only product direction: no grower portal yet

**Decision:** CRX Manager's near-term roadmap targets internal/office users only; "beyond
parity" features (Office Cockpit, etc.) are built for staff, not growers.
**Why:** owner call — a grower-facing portal is a bigger investment than the current business
need justifies.
**What this forbids/implies:** don't design new features assuming grower login/self-service;
that's a future, separate decision. (Source: session memory — verify with Mason before relying
if this becomes load-bearing for a new feature.)

---

## 2026-06-23 — Two-acre model: full boundary acres vs. edited billable acres

**Decision:** Fields carry two acre figures — `measured_acres` (from the mapped boundary) and
an editable `override_acres`; per-acre billing always uses the edited/override figure via
`COALESCE(override_acres, measured_acres, total_acres)`.
**Why:** a GPS/satellite boundary's raw acreage often doesn't match what the grower is billed
for (buffers, waterways, etc.), so billing needs a human-correctable number distinct from the
mapped one.
**What this forbids/implies:** never bill off the raw boundary acreage directly; always read
the billable figure through the override-first COALESCE, and any new acre-consuming feature
must respect the same precedence (verified: migration `20260623120000`).

---

## 2026-06-17 — Split invoices modeled order-side, allocated by field/acre

**⚠ SUPERSEDED by the 2026-07-17 "split-billing model = per-line custom splits on the FIELD-APP
path" entry (above).** Kept for historical rationale
only. The operative surface is now the FIELD-APP path (per-line custom splits); the order-side
`order_shares` engine is unproven and slated for retirement. Do NOT treat the guidance below as current.

**Decision:** Multi-customer billing splits live on the order side (`order_shares` /
`invoice_shares`), allocated by field/acre rather than by dollar percentage alone.
**Why:** the real-world unit of split billing on a farm job is the field each customer's acres
were treated on, not an arbitrary percentage.
**What this forbids/implies:** `order_shares`/`invoice_shares` are the split-billing surface;
don't reach for one of the other dormant split tables (`order_item_field_allocations`,
`field_app_location_shares`, `job_field_shares`) for new split-billing work without checking
which one is actually live for that flow first (verified: docs/CHANGELOG.md 2026-06-17 entry).

---

## 2026-06-16 — Auto-push to `main` authorized for green, reversible code

**SUPERSEDED 2026-07-14 — direct pushes to `main` no longer exist for anyone (the `protect-main`
ruleset; see the 2026-07-13 Codex push/merge entry). All code lands branch → PR → required checks →
review → merge, per `AGENTS.md` and `.claude/commands/ship.md`; `AGENTS.md` says never push directly
to `main`.**

**Decision:** Once a code change (not a migration) passes the full gate — lint, typecheck,
build, tests, Codex review — an agent may push it to `main` without a further in-chat OK.
Vercel's one-click rollback is the safety net.
**Why:** Mason wants momentum on ordinary reversible work; a frontend push to a Vercel-hosted
app is trivially undoable, unlike a live migration or data mutation.
**What this forbids/implies:** this authorization is code/frontend only. Live migration apply,
edge-function deploy, deleting data, and force-push remain hard-gated behind explicit
in-conversation approval every time (verified: referenced as "Mason 2026-06-16" across
docs/loops/*, docs/build-loops/*).

---

## 2026-06-14 — Prepay "earmark" engine SHELVED pending a reserved-pool redesign

**Decision:** The booking-prepay earmark engine (3 migrations: `20260613240000`,
`20260613250000`, `20260613280000`) and its frontend controls were pulled from the go-live
batch and parked in `docs/roadmap/shelved-earmark-engine/`.
**Why:** Codex review found it could double-spend and misreport funds because it trusted
per-credit balances while a second legacy code path (`apply_remaining_prepayments`) spent the
same money from an aggregate balance with no shared guard — a real money-integrity bug, not a
style nit.
**What this forbids/implies:** do not re-apply the 3 parked migrations or re-add the earmark
UI as-is. Any revival needs the reserved-pool redesign described in that README (a dedicated
reserved balance, not a patch) plus a fresh Codex-gated build.

---

## Foundational (~2026-05) — Core engineering invariants; money storage clause superseded 2026-08-10

**Decision:** Four rules fixed at the project's foundation: (1) money used bigint cents and never
floating-point; (2) business invariants (balances, inventory,
state transitions) are enforced in Postgres RPCs/triggers/constraints, not React; (3)
`src/lib/db.ts` is the only Supabase client, and `assertRpcResult()`/`checkMutationResult()`
are mandatory after every RPC call/`.update()`/`.delete()`; (4) every mutating RPC accepts and
actually enforces `p_idempotency_key text DEFAULT NULL` (added after repeated double-submit
bugs, e.g. the 2026-07-10 `save_job_applied_record` fix).
The first clause is superseded by the 2026-08-10 exact-whole-cent decision above: bigint cents
remains mandatory for new storage, while legacy PostgreSQL numeric-dollar storage is approved only
after exact arithmetic, clean finite whole-cent values, and an active finite whole-cent CHECK are
verified. Dirty or unconstrained columns remain tracked findings. The other three rules remain
current and unchanged.
**Why:** these are the recurring bug classes (money bugs, invariant bypass via a second code
path, double-submits from retries/flaky networks) that have cost the most rework historically.
**What this forbids/implies:** any new RPC, migration, or money-touching code that violates
one of these four is a defect, not a style choice — these are enforced in AGENTS.md as CRX
Hard Rules, not just convention.

---

## Foundational (still current) — Docs & tooling: AGENTS.md is canonical, HARD over SOFT

**Decision:** `AGENTS.md` is the one hand-maintained, cross-agent contract; `.agents/` and
`.codex/hooks.json` are generated adapters (via `scripts/sync-agent-workflows.mjs`) and must
never carry an independent copy of workflow logic. Separately, whenever a safety rule matters,
it should be encoded as a hook/test/type-check (HARD, actually blocks bad output) rather than
added as another line of prose (SOFT, just advises and dilutes over time).
**Why:** two competing hand-written rule sets drift out of sync silently; prose rules pile up
and get skimmed past, while a hook can't be forgotten.
**What this forbids/implies:** never hand-edit `.agents/` or `.codex/hooks.json` directly to
add logic — edit the source under `.claude/` and regenerate. When tempted to add a new prose
rule for something that really matters, prefer writing a hook/check instead.
[Update 2026-09-26: the `.codex/hooks.json` half is wrong — `scripts/sync-agent-workflows.mjs`
generates only `.agents/`. `.codex/hooks.json` is hand-maintained: it invokes the shared hooks in
`.claude/hooks/` through the portable adapter, and any Claude/Codex hook difference must be
declared in `scripts/agent-manifest-parity.mjs` (see `CLAUDE.md` and the 2026-08-24 CodeRabbit
config entry). The rest of this entry stands.]

---

## How to add an entry

Append a new entry at the **top** of the decision list (right after this file's header, before
the newest existing entry) whenever Mason makes an irreversible, architectural, or
business-policy call — not for routine bug fixes or ordinary feature work. Use the format:

```
## YYYY-MM-DD — <decision title>

**Decision:** one sentence — what was decided.
**Why:** plain English — the reasoning, in terms a non-coder owner would recognize.
**What this forbids/implies:** the operative rule an agent must follow because of this decision.
```

Keep each entry under ~8 lines total. **Never rewrite or delete a past entry** — if a decision
is later reversed or superseded, add a **new** entry describing the reversal, and reference the
old entry by its date/title (e.g. "Supersedes 2026-06-14 — Prepay earmark engine SHELVED").
Update the "Last verified" date at the top only after re-reading the whole file; adding an
entry alone does not change it (2026-10-29: every PR bumping it made them collide on merge).
