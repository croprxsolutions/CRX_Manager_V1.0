# Field jobs: settle before the stock switch is turned on

Date: 2026-12-24. Migration `20270503090000_field_before_stock_switch`. Database only, one file. It does not turn on `field_batch_stock_enabled`. Follows `docs/plans/2026-12-21-field-25-lite-CONTRACT.md` ("Must be settled before the stock switch is turned on") and `docs/plans/field-application/CONTRACT-field-billing.md`.

"Batch job" means `jobs.stock_path = 'batch'`. An ordinary job (`at_completion`) saves, completes, bills and edits exactly as before.

| # | Rule | Where it is kept |
|---|---|---|
| B1 | A completed batch job keeps what it bills from: customer, season, application service, fields and their acres, payer split with its Primary payer, and each recipe line's product, amount, unit, rate, rate unit, price and source. They are compared exactly. Notes, dates within the season, people and the vehicle may still be saved. An invoiced batch job keeps the same; as before this file, a save on one is refused even for notes when the job has planned fields or lines. What was sprayed changes through a correction; a missed field is added there as a pass | `save_job`, same lock and refusal as the existing completed-job rule |
| B2 | After a job closes, a tank a kept pass sprayed keeps at least one product, or some carried into it. So does the tank of a filed pass that was edited to no acres and not removed. The whole fix is refused, so no stock moves; the pass is moved or removed first. A fix that would leave a sprayed tank with more than 100 corrections behind its pass is refused too, by the test Finish uses: the pass is saved again on the current mix first. A tank nothing was sprayed from may go to zero. An open job is unchanged: close checks it | `correct_field_load` |
| B3 | "Usage changed" on a finished correction also shows when anything the bill is worked out from changed: the quantity of each line, and each pass's acres, field, day, payers and their shares, and what its tanks held, the grower's own products too. They are read as the bill reads them, before it rounds, and compared whole, so it may show for a change that moves no cents. A correction opened before this file compares as it did | `_field_job_field_acres`, `_field_job_billable_changed` |
| B4 | "Left" on the job screen and the crew phone no longer takes off a closure that a later save of the pass reopened, so it agrees with close | `get_field_job_work` |
| B5 | A pass whose rate cannot be worked out, or a product carried in from a tank it was entered on in a unit with no stock amount, is listed as not compared with the label maximum. When the part that can be compared is over on its own, it is listed as over too. Still a note, never a stop | `_field_job_label_check` |
| B6 | A repeated lot save answers "saved" only while no correction has filed that spray record again since. Otherwise it says the record changed, and the screen loads it again | `set_application_record_lots` |
| B7 | Lot Trace shows an archived lot's field by the name it had when the correction archived the record, with today's name after it when that differs. When the customer has another field of the same name, a batch job's row adds what Field Setup holds that tells them apart; when that is the same too, each field's number in the order they were set up | `get_lot_application_trace` |

**Who.** No role gains or loses an action. Every function keeps its checks, its grants and its lock order (jobs in id order, tanks, stock, then the caller's staff record). New helpers run for no API role. B1 also holds for an admin and during a correction.

**Retries.** Every function keeps its retry key. A retry of a save that worked returns that save's result, except B6.

**Old browser tabs.** No screen edits a completed job, and a batch save already needs the job's current version. No function changes its name, inputs or the shape of its answer; a correction's stored acres list ends with one more entry, what the bill is worked out from.

**Existing rows.** Batch jobs do not exist in production while the switch is off. No table or row changes.

**Undo.** `scripts/smoke/field-before-stock-switch-reverse.sql` puts every replaced body back, checked by fingerprint, drops the two helpers, and takes the added entry out of open corrections so they compare as before. A correction opened before this file and finished after it may then show "usage changed"; there are none unless field stock was on in between.

**Kept as it is, on purpose.** Any later save of a pass that reports acres left, a change to its weather or notes too, opens the acres the office closed, and the office closes them again. Matching a closure to a report was tried and taken out: it could count an old decision, and all it saved was one more click. Also as before: a closure that waited while a pass was saved counts for the report saved meanwhile.

**Limits kept.** A spray record does not store its field's name when it is filed. A field renamed between filing and the first correction shows the later name in Lot Trace; keeping the name at filing would need a change to how records are filed. A rate stored with more digits than a browser keeps cannot be sent back unchanged, so a save of such a completed job is refused; no screen edits a completed job. The lot save compares the time its receipt was written with the time a record was archived; they are taken at the start of the save and at the moment of archiving, so one transaction that did both would be told the record changed. Nothing does both.

## Proof

On a real-schema database, each before (shows the gap) and after:

1. When a completed batch job is saved with one billed value changed, then nothing is saved. When only its notes change, then it saves. When a field is added, then the same refusal, and the job stays ready to bill. On an invoiced job, notes alone are refused as before.
2. When a closed job's sprayed tank is corrected to no product, then it is refused and stock, tank and revision are unchanged. After the pass is removed it goes through and the correction finishes. When the tank has 100 corrections behind the pass, then the next one is refused until the pass is saved again; the 100th goes through. When a filed pass was edited to no acres, then its tank cannot be emptied until the pass is removed.
3. When a correction changes only a pass's day, which field or tank a payer has, a sliver of a split, a hair of an amount, or the grower's own product, then Finish says usage changed. When only notes changed, then it does not.
4. When a pass is saved again after its acres were closed, then the acres show as left for the office and the crew, and close asks for them. When the office closes them again, then the job closes.
5. When a pass has no rate, or a carried-in product has no stock amount, then the job's usage lists that product as not compared.
6. When a lot save is repeated after a correction cleared the lots, then it is refused as changed. Repeated before one, it returns its result. When its receipt is cleared while it is answered, then it never says saved after such a correction.
7. When a field is renamed, or shares its name, even with every detail the same or after one was sold, then the lot search tells which field it was.
8. An ordinary job's save, completion, invoice and edit give the same rows and cents before and after. Every role, a waiting second writer, retries and the undo behave as above.
