# Contract: the applicator's phone knows when a tank's finish is out of date

**Today.** The phone reads a tank's recorded finish (ran dry, or the gallons left) but not which mix it was recorded for. After the tank is corrected, the phone still says the finish is recorded and offers only "Load not finished yet". The job cannot close until the finish is recorded again, and the applicator, who read the gauge, cannot do it. `get_field_load` now says `leftover_is_current` (`20270504230000`), and `save_field_work_pass` already accepts a new finish for a corrected tank. Only the phone's screen stands in the way.

A correction changes the products in a tank, never its gallons (`correct_field_load` takes inputs only). So the old reading is out of date for the record, but it is still the last known reading of the tank.

## Behavior

1. **Finish out of date** (`leftover_is_current` is exactly `false` and a finish is recorded): all four answers can be picked: Load not finished yet, Ran dry, Gallons left staying in the tank, Gallons left moved to a tote.
2. **Until a new finish is given, the old gallons keep counting** toward what the tank held, as strictly as today. A new finish on this entry takes their place and is counted once, with the 5% allowance every finish recorded with an entry gets (Mason, "Up to 5%"), and the same "gallons not accounted for" tick.
3. The phone says why it asks, as history: "This tank's mix was corrected after its finish was recorded (40 gallons left, staying in the tank). Record its finish again, or answer Load not finished yet." It does not say the gallons are still there. Nothing is filled in.
4. **Finish up to date** (exactly `true`): as today, only "Load not finished yet". The sentence "If the office corrected this tank, ask them to record its finish" goes away, because the phone now knows.
5. **Not said, or anything else** (the database not updated yet): as today, with today's words.
6. The database refuses "staying in the tank" when the rig has mixed another tank since, and any change to gallons the next tank already took. The whole entry is refused and nothing is saved. The phone then says to ask the mixer or the office to record the finish, and that the work can be saved first with Load not finished yet if the gallons fit. When they do not fit beside the old reading, the phone names the same way out. (The tablet can record a taken carry again as it is; the phone's save cannot.) A tank with an invoiced job keeps the database's own sentence.
7. A finish typed but not saved is kept when the form is reopened and the same tank, on the same mix, still has an out-of-date finish. It is cleared when a current finish has taken its place, and the tank is asked again when the mix changed, as today.
8. In the open form, an entry whose answer was lost keeps its retry key and first readings; what the phone reads about the old finish is no part of that key.
9. A finish that cannot be read still stops the save, out of date or not.

## Not changed

Database functions and rules. A new finish changes the tank's usage through those rules, as one recorded on the tablet does. Who may save an entry. The 5% rule. What closes a job. The mixer tablet. A finish can be recorded on the phone only together with a work entry; when all the work is already saved, the mixer or office records it on the tablet.

## Files

`applicatorTankRead.ts` (read and words), `applicatorPhoneApi.ts` (limit, two refusals), `applicatorPhoneFormUtils.ts` (carry the value to the draft), `ApplicatorWorkEntryForm.tsx` and `ApplicatorWorkEntrySections.tsx`, their tests, one browser test. No migration. Needs `20270504230000` for the new behavior; safe before it (5).

## Proof

- Unit: true, false, not said, other values, none recorded, out of date but unreadable; the old gallons still stop an entry without a new finish; a new finish replaces them and is counted once; the finish is sent with the current mix, also for an entry that names an earlier mix; both refusals.
- Page: a corrected tank offers all answers, shows the old finish, saves the new one; an up-to-date one offers one answer; a kept draft keeps its typed finish; a lost answer retried sends the same request.
- Browser with the real local database, as an applicator: finish recorded, tank corrected, a second entry records the finish again and the database says it is up to date; "staying in the tank" refused after another tank was mixed on the rig, and the same entry then saved as not finished.

## Plan review (Astra, 20 findings), what became of each

- **Used:** 1, 2 (item 2 rewritten: the old gallons keep counting), 6, 8, 9, 12, 15, 17, 18, 20. In 1, giving the same 400 gallons again does pass within 5%. That is the rule for every finish recorded with an entry, so it stays.
- **Older, unchanged by this and not built here:** 3 (Reload loads starts the tank over), 4 (retry keys live in the open form only: Mason, 2026-12-09, PR #3340), 5 (someone else records the finish first: the save is refused with "This load changed. Reload its current mix", and an entry without a finish is flagged by the office tank check), 13 (a tank of zero gallons), 14 and 16 (words of today's answers). 19 (the exact 5% edge could miss by a rounding error) is fixed.
- **Not a problem:** 7 (the database's sentence already says a job on the tank is invoiced). 10 (a tank corrected between the two reads: the save names the older mix as current and is refused whole). 11 (a finish belongs to the tank, and the label already says earlier or current).

## Code review (Astra at 6c129fb6ef: 0 HIGH, 2 MED, 3 LOW)

All five fixed: the refusal could send the applicator in a circle when the work does not fit beside the old reading; rounding at the exact 5% limits; the browser test's setup was never committed; its batch switch after a killed run; no test held the old finish out of the retry key. Five older ones it named stay as they are: other people's work on a shared tank is not counted on the phone, a retry skips the checks, Reload loads starts the tank over, retry keys end with the form, a tank of zero gallons.

Second round (at 2d91107ecc: 0 HIGH, 3 MED, 3 LOW). Fixed: the words that could make the applicator clear a finish just typed; a refused finish now stays explained on the form. Not changed: a lost finish answer followed by Reload loads and typing the work again is a new entry, which the office reviews as a same-day second one, the same as for a first finish today (Mason, 2026-12-09, PR #3340); a retry shows the answers it will send again, and a changed answer is checked against the tank as it is now; the rounding allowance is a millionth of a gallon; a rig left in the test copy by a killed browser run is invented and local.
