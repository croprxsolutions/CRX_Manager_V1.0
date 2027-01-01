# Contract: the mix form names what a rig carries in

**Asked for (Mason, 2026-12-29):** "Yes, do the two tablet leftover fixes next". (1) Name the product in the leftover, not only its gallons. (2) Never leave a leftover out because the earlier job is closed or invoiced.

**The rule.** For the picked rig, before Confirm, the mix form shows what Confirm would take from that rig's last tank at that moment: the gallons and every product in it, with an estimated amount. When there is nothing to take, the form says why, because that never proves the tank is empty. Everyone who may mix sees the same answer. The form never stays silent about a rig.

It is a look, not a hold: another tank or a correction can change it before Confirm. The promise is for a new tank confirmed while the rig's records stay as read. A Confirm sent again after a lost reply returns the tank it saved the first time, whatever the form shows by then.

Read at `135fcb428c`; built after the cold challenge (last section). Field loading is still switched off.

## Today

- **What Confirm takes.** `confirm_field_load` (only body: `20270413210000`, lines 1499-1525) looks at one load, the rig's newest. If its leftover is `carried`, above zero and not yet taken, the new load takes all of it. It does not look at whose job it was or whether that job is closed or invoiced, so **an invoiced source is taken too**. Otherwise it takes 0. It adds the flag "already used" when the newest load's leftover was taken, or when the newest load itself took one and has none waiting. So a newest load with no leftover recorded gives 0, with that flag only if it took one itself. When the newest load itself took a carry-in and then ran dry, or has no leftover recorded, Confirm still marks the new tank for review as already taken; that is how Confirm works today and is not changed here.
- **What the form shows.** `RigNotes` (`MixerLoadForm.tsx` 159-184) takes a gallons figure from any open job on the rig. That figure is the last column of `get_mixable_jobs` (`20270505070000`, lines 788-797), which has its own rule: the newest *untaken* carried load, hidden from everyone once a source job is invoiced, and from an applicator who did not confirm it and is not on its jobs once none of them is open. With no open job on the rig, the form only says the leftover is not shown.
- **The mix.** After Confirm, the saved tank shows `carried_in_mix` from `_field_load_carried_mix` (`20270417120000`, line 1860). It works on any load and any gallons, so it can answer before Confirm too. It follows a leftover back through earlier tanks and uses each tank's current, corrected contents. It **leaves out** a product entered in a unit with no stock conversion, without saying so.

## Who sees what

| Person | Today | After |
|---|---|---|
| Admin; sales rep with Job Schedule on | Gallons, until a source job is invoiced. No products. | Gallons and products, always |
| Applicator who confirmed that tank, or is on the source job (that access ends some days after the job closes) | The same | The same |
| Any other applicator | Gallons, only while a source job is open | Gallons and products, always |
| Sales rep with Job Schedule off | "Your login cannot mix loads." | No change |
| Sales rep or applicator with Mixer Tablet off | The page does not open | No change; the new read follows the page |
| Driver, any other role, signed out | Refused | No change |

An applicator may already mix for any open job on any active rig, and the saved tank already shows them this mix straight after Confirm. The new answer holds no customer, job, tank number, supplier, warehouse, price or cost.

## Database: one new read, nothing replaced

`20270505080000_rig_carry_in.sql` adds:

`public.get_rig_carry_in(p_vehicle_id uuid) RETURNS jsonb`, `plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp`, owner `postgres`. Execute is revoked from `PUBLIC, anon, authenticated, service_role`, then granted to `authenticated` only. It writes nothing, so it takes no retry key.

1. `AUTH_REQUIRED` when nobody is signed in. `INSUFFICIENT_ROLE` for anyone who is not an active admin, an active sales rep with Job Schedule on, or an active applicator. `PAGE_ACCESS_DENIED: mixer` for anyone but an admin whose Mixer Tablet page is switched off. It reads the off list itself, so it needs nothing from the page-lock migration. A rig that is unknown or not active: `FIELD_LOAD_RIG_INVALID`, as Confirm says.
2. The same choice of load as Confirm: the rig's newest by `confirmed_at DESC, id DESC`, then the same three conditions.
3. The answer: `{"reason": "CARRIED", "gallons": 60, "leftover_is_current": true, "products": [{"product_name", "customer_supplied", "amount", "unit"}]}`. Nothing to take: a reason, `0`, `null`, `[]`.

   | Reason | When |
   |---|---|
   | `NO_EARLIER_LOAD` | The rig has no load |
   | `EARLIER_NOT_COUNTED` | The load right behind the newest still has a carried leftover nobody took |
   | `ALREADY_TAKEN` | The newest load's leftover was taken |
   | `NOTHING_CARRIED` | The newest load ran dry, went to a tote, or had none |
   | `NOT_RECORDED` | The newest load's leftover was never recorded |

   Only the load *right behind* the newest is looked at for `EARLIER_NOT_COUNTED`. An older one often cannot be recorded any other way (its mix already has its one answer, or its job is billed), so it would be named on every later tank for good and hide "never recorded".
4. The products are found from the tanks themselves: every row above zero in the current mix of the source and each tank behind it, one line per product id, stock unit, and CRX's or the customer's own (Mason, 2026-12-08, Q10: "by owner"). A renamed product shows one name, its newest, also when both CRX's and the customer's own went in. A product whose amount is not known has one line per owner, without a unit: two lines that both say "amount not known" would tell the mixer nothing more.
5. Amounts come from `_field_load_carried_mix`. **An amount that cannot be trusted anywhere in the chain is null, never a partial sum**, and the product is still named:
   - more was carried out of a tank than it held (mixed plus carried in, so also anything from a tank of 0 gallons), or more than 100 tanks lie behind: every amount is null;
   - a row of that product has no stock conversion: that product's amount is null.

**Not chosen.** New columns on `get_mixable_jobs`: still nothing for a rig with no open job, and its return shape would have to be dropped and rebuilt. `get_field_load`: refuses an invoiced tank and shows customers. One shared helper that Confirm also calls: rewrites Confirm for a display fix. The choice of load is therefore written twice. The migration checks that Confirm and the mix helper have the reviewed body, owner, `SECURITY DEFINER` setting and search path (not who may call them), and the proof compares every answer with the Confirm that follows it.

**Undo:** `scripts/smoke/field-rig-carry-in-reverse.sql` drops the function, newest migration first. No data depends on it.

## Screen

`MixerCarryIn` reads the picked rig when the form opens, when a rig is picked, when **Check the rig again** is pressed (always there under the words), and whenever the tablet starts to read its job list again while the form is open, also when that list read fails or never ends. Only the newest read may show, whatever order they answer in, and the old answer goes as soon as a read starts. Nothing is read while a tank is being saved, because the answer could already count that tank; what is due is read after it. A read with no answer in 15 seconds has failed. An answer that is incomplete, contradicts itself or is not known to the app has failed too. Nothing here blocks Confirm, suggests an amount, or touches what was typed or the pending tank.

| When | Words |
|---|---|
| Reading | Checking what this rig carries in… |
| Something carried | **Already in this rig: 60 gal carried in from its last load.** Estimated from recorded loads: *(list)* Confirm counts it for you. Enter only what you add now; the recipe below is the full plan. *(The recipe part is left out when the plan could not be read.)* |
| Each product | Product A: 1.5 Gal · Product B: less than 0.01 Gal · Product C (customer's own): 2 Lb · Product D: amount not known |
| No product listed | The list and its heading become: No product is listed for it, so check the tank. |
| Leftover not recorded for the current mix | Added: This leftover was not recorded for that load's current mix, so check the gallons. |
| `NO_EARLIER_LOAD` | No earlier load is recorded for this rig. Check the tank before filling. |
| `NOTHING_CARRIED` | No carry-in is recorded from this rig's last load. |
| `NOT_RECORDED` *(amber)* | The last load's leftover was never recorded. Check the tank before filling: Confirm will count 0 gallons carried in. |
| `EARLIER_NOT_COUNTED` *(amber)* | An earlier load's leftover is still recorded, but Confirm will not count it. Check the tank and ask the office. |
| `ALREADY_TAKEN` *(amber)* | The last carry-in was already counted on another load. Check what is left in the tank before filling. |
| Could not be read *(amber)* | Carry-in could not be checked. Confirm counts the leftover recorded for this rig, which may differ from what is in the tank. Check the tank before filling. |
| Refused *(amber)* | The reason: "The Mixer Tablet page is switched off for your login. Ask the office.", "Your login cannot mix loads. Ask the office." or "You are signed out. Sign in again." |
| Rig not in use *(amber)* | The rig you picked is no longer in use. Pick the rig this tank is on. |

The "current mix" line says only what the stamp proves. When it is absent, nobody may have measured again: on a closed job the database moves the leftover to the corrected mix by itself.

A picked rig that leaves the list, or that the database says is not active (on this read or at Confirm), is cleared, with the typed amounts kept. It is not picked again until somebody picks it. The **job list** keeps its figure and now adds "(the tank form shows the current figure)". The **saved tank** and the job's list of tanks use the same words for small and missing amounts and for the customer's own product, and still says "estimate".

The "no open job" warning goes, because that rig is now read like any other. The "different rigs" warning stays.

## Every case

| Case | Result |
|---|---|
| Nothing to take | The reason, and Confirm takes 0 |
| One product | Gallons, product, estimate |
| Carried twice (X into tank 2, which adds Y, into tank 3) | X and Y, both scaled by the whole tank |
| No product rows left (all corrected to zero) | Gallons and "No product is listed for it, so check the tank." |
| Product with no stock conversion, all or part of it | Named, "amount not known" |
| More left than a tank held, here or further back | The recorded gallons, every product "amount not known". Confirm still takes the recorded gallons. |
| 0 gallons mixed on 60 carried in | A tank of 60: amounts as usual |
| Source closed or invoiced | Shown to everyone who may mix |
| Source corrected | Products from the corrected mix and the recorded gallons, with the "current mix" line unless the leftover was moved to it. Confirm takes the same. |
| Taken by another tank after the form read it | Confirm decides, as today: 0 and the flag, or the newer tank's leftover. The saved tank shows what was taken. |
| Two rigs; ticked jobs on different rigs | Only the picked rig's leftover. A late answer for the other rig is dropped. |
| Rig with no open job | Shown like any other |
| Reply to Confirm lost, sent again | The first saved tank, once. The form's figure decides nothing. |
| Old app, new database | Exactly as today; nothing it calls changed |
| New app without the function, or no signal | The amber line. Mixing goes on. A fallback for a failure, not a way to land. |

## Not changed

What Confirm saves or takes; any stored row, stock, usage or billing; who may mix; `get_mixable_jobs`. No office flag for a leftover that was never recorded: on 2026-12-06 Mason asked for one in the database (mt-d), and on 2026-12-10 he chose to leave it out. The form now tells the mixer instead.

## Proof

`prove-field-rig-carry-in-real-schema.mjs`, in a throwaway database, as the real callers:

- **Before:** what the job list says beside what Confirm then takes, for an invoiced source, a completed one, and a rig with no open job.
- **After:** each case above, with products and amounts worked out by hand, then the next Confirm: its source, gallons and mix against the read, each product, owner and unit on its own, and the known amounts also when another one is not known. Also equal times, a renamed product, a changed stock unit, two products with one name, and a chain of 100 tanks and one more, every tank of it saved by Confirm.
- **People:** each kind of login, signed out, the service login, rigs out of use or unknown, and the exact keys of the answer.
- **Retries:** a lost reply sent again, again after its receipt expired, and two tablets saving on one rig at once, the second seen waiting for the first.
- **Refused:** on another body, owner, `SECURITY DEFINER` setting or search path of Confirm or the mix helper.
- **Unchanged:** every other function, and every row of the nine tank and job tables, before and after the migration and the undo; then applied again. Other tables are not compared. The migration has no statement that writes a row of the app's data.
- **Smoke:** gallons, each reason for none, products and amounts, one role refused and the page switched off. It is run against thirteen wrong versions of the read and catches each.
- **Screen tests:** every wording; late, failed, stalled and malformed answers in any order; asking again; a rig taken out of use; a leftover recorded while the form is open; the saved tank and the job list.

## Landing and files

Database and screen land in `Dev` in one PR, with `20270505070000`. Until the migration has run, the form says the carry-in could not be checked; mixing goes on.

Database: the migration, undo file, prover, smoke file and its spec entry, changelog, migration note, `rpc-functions.md`. Screen: `mixerTabletApi.ts`, `mixerLoadDraft.ts`, the new `MixerCarryIn.tsx`, `MixerLoadForm.tsx`, `MixerJobList.tsx`, `MixerJobLoadsModal.tsx`, `MixerLoadView.tsx`, tests. The combined branch also changes `MixerLoadForm.tsx` (the question about a product already on the tank); the two are joined there before its review. Follow-ups: Mason's private findings list.

## Risks

- A later change to how Confirm picks a load must change this read too. The prover catches it if it is run.
- A rig that carries every tank all season lists old products in trace amounts, back to 100 tanks. Past that, no amount is given and older products may be missing.
- One more small read each time a rig is picked.

## Questions for Mason

None is needed to build this.

**Separate recommendation, not in this contract:** check once more at the Confirm press, in case a leftover was recorded or taken while the form sat open. The database part is free (the same read) and the tablet already reads the plan again at that moment (`MixerTablet.tsx` 599). It would add one step: when the answer differs, show it and ask for a second tap. Recommended: yes, as a small screen-only follow-up. A tank saved in the same second could still slip past it.

## Challenge

Astra (`gpt-6.3-astra`), 2026-12-29, on `29006217ea`: 19 findings, "build after fixes". Each was checked against the code.

1. BLOCKER, zero does not mean empty: fixed, a reason with every zero. One narrowing: only the load right behind the newest counts as passed over (Database, 3).
2. HIGH, impossible leftover: fixed, no amount anywhere in that chain.
3. HIGH, the correction line promised too much: fixed, it says only what the stamp proves.
4. HIGH, part of a product unconverted: fixed, no partial sum.
5. HIGH, a tank of 0 gallons: fixed by the rule for 2, on mixed plus carried in.
6. HIGH, the saved tank can disagree: the cheap part is fixed (small, missing, customer's own). What its database answer leaves out is a follow-up.
7. HIGH, a late answer for the same rig: fixed, only the newest read shows.
8. HIGH, a repeated Confirm: the promise is narrowed; the lost reply is proven.
9. HIGH, who may ask: any active rig for everyone who may mix (coordinator, from Mason's yes to this fix); this read follows the Mixer Tablet page.
10. MED, amounts in the entered unit: declined. A second amount in a unit that cannot be compared with the others invites adding them up; the name and "amount not known" send the mixer to the tank.
11. MED, grouping: fixed, by product id, unit and owner.
12. MED, chains over 100 tanks: the claim is corrected, and such a chain gives no amounts.
13. MED, "added when you confirm" could be poured twice: reworded.
14. MED, one message for every failure: fixed; a stalled read ends in a message and can be asked again.
15. MED, a rig that left the list: fixed, cleared, typed amounts kept.
16. MED, the job list figure can differ: its words now point to the form.
17. LOW, two descriptions of today: corrected.
18. LOW, malformed answers: checked, and treated as not read.
19. LOW, landing order: database first.

### Review of the build

Astra on `ad35ff0bbb`, with a security and a schema read: no BLOCKER or HIGH. Fixed: a rig not in use is really cleared; an answer that contradicts itself is not read; a job list read that fails or stalls also reads the rig again; one name per product; no read during a save; no recipe words without a recipe; words for an expired session; a stricter migration check, smoke and proof. Decided otherwise:

- A product whose amount is not known has one line without a unit (Database, 4), not one per stock unit.
- The proof's claim about unchanged rows is narrowed to the tables it compares.

Astra on `c807419edb`: no BLOCKER or HIGH, nine findings. Fixed on the screen, in the smoke and in the proof; the migration is unchanged. A rig Confirm refuses is cleared at once; the same rig picked again is read again; an amount of 0 or one that is no real number is not read; an expired login gets the sign-in words; the smoke and the proof compare per product. Declined:

- Past 100 tanks carried in a row without ever running dry, the form does not say that an older product may be missing (Risks).
- After some 100 such tanks, an amount too small for the screen to hold is left out of the saved tank.

## Settled for Luna

- After Confirm, the saved tank can still leave out a carried product entered in a unit with no stock amount, though the form named it (Luna MED, review of the move to Dev). Kept: the database's answer for the saved tank is also what closing a job, usage and billing read, so changing it needs its own review. Nothing is lost: the product stays on the tank it was entered on, and the job's usage lists it as not compared with the label maximum (`20270505070000`, rule B5). On Mason's private findings list.
- The form reads the rig when it opens, when a rig is picked, when asked, and with the job list, not at the Confirm press. Kept: the saved tank shows what was really taken. A check at Confirm is the recommended next step.
