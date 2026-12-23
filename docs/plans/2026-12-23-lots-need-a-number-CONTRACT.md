# Lot editor: a lot row needs a lot number (#4013)

Facts read at `3b63191458` (staging, 2026-12-23).

## Outcome

While the editor is open, Save never leaves out a row that has a quantity or a unit, and never deletes a saved lot because its number was cleared. It refuses, says which products need a lot number, marks the rows, and keeps everything typed.

**Why it happens today.** `handleSave` in `src/components/LotsEditorModal.tsx` skips every row whose lot number is blank, then sends the rest as the record's whole new list. The database replaces the list. So a new row with only a quantity is lost, and a saved lot whose number was cleared is deleted. Either way the screen says "Saved" and Lot Trace can miss the application.

## The rule

On Save, for each row, spaces count as blank:

| Row | Result |
|---|---|
| Lot number filled in | Saved, as today |
| No lot number, but a quantity or a unit | Save refused |
| No lot number, and the row was loaded from a saved lot, even with no quantity or unit | Save refused |
| New row, all three boxes blank now | Ignored, as today, whatever was typed there before |
| Any row whose quantity box holds a half-typed number, such as "1e" or "1." | Save refused. A number box reports it as empty, so the row would be saved without it or left out. The box becomes a text box with a number keypad, so Save sees what was typed |
| Row removed with the trash button | Removed on Save, as today |

A refusal happens before any request is sent, and it neither uses nor resets the retry key, so an earlier save with no answer keeps its protection. The editor stays open and nothing typed is lost. Missing numbers are checked first, on every row, before the duplicate and quantity checks. After a refusal each row that still breaks the rule is marked, with a line of text beside it, until it is fixed or removed.

Typing a saved lot's own number back restores the receipt it was saved with, or no receipt if it had none. To link an old lot to a receipt, remove its row and add it again from the list. Changing a saved number to a different one stays an ordinary correction, as today.

Emptying a lot number no longer deletes the lot; the trash button does. Mason was told this on 2026-12-22, was asked to say if he wanted clearing the number to delete, and did not ask for it.

## Files

`src/components/LotsEditorModal.tsx` and its test, this contract, one changelog entry. No database change.

## Who may act, and other ways in

Unchanged. The database function `set_application_record_lots` already refuses a lot with a blank number (`LOT_MISSING_NUMBER`), so the server never stores one. It cannot see a row the screen left out, so this rule has to live in the screen. The editor is the only screen that calls it. The other writers of this table (filing a blend ticket or a field load, reversing a record, a correction) do not use the editor and do not change.

## Existing rows, timing, undo

- Existing rows: none need conversion. A table check refuses a blank number.
- Double click, retry, two users, a stale record, a record being corrected: unchanged. The new check runs before all of them and sends nothing.
- The reloads that already exist (stale record, correction started, uncertain earlier save) still replace what was typed, with their own message, and clear the marks. Opening another record clears them too.
- Rollout: screen only, on top of #4479, which must be live first. A tab opened before the deploy keeps the old behavior until it is reloaded.

## Not included

- An off-record product's old lot makes the whole save fail (tracked in #3941).
- Asking before the editor closes with unsaved changes, or before a trashed saved lot is deleted. Both behave as today.
- The retry key when the editor is reopened (#4474), and the editor's access checks (#4475).

## Proof cases

1. When a new row has only a quantity, then Save sends nothing, the message names the product, and the quantity is still there. Same for a quantity of zero and for only a unit.
2. When a saved lot with no quantity has its number cleared, then Save sends nothing and the lot is not deleted.
3. When a lot number is only spaces and a quantity is filled in, then Save is refused.
4. When a blank new row sits beside a good lot, then the good lot saves and the blank row is ignored.
5. When a saved lot is removed with the trash button, then Save sends the list without it.
6. When the missing number is typed in after a refusal, then the mark goes away and Save sends every row once.
7. When two products each have a row that needs a number, then both rows are marked and the message names both.

8. When a saved lot that came from a receipt has its number cleared and typed back, then it is saved with the same receipt, even if another receipt has the same number. A saved lot without a receipt stays without one.
9. When a quantity box holds a half-typed number, then Save is refused, with or without a lot number.
10. When a save is refused, then the retry key is neither used nor reset.

Cases 1 to 3 and 7 failed on the current code first (5 failed, 16 passed). All run in the component test. Cases 1, 2, 4, 5, 6, 7 and 9 are also done in a browser against the local database with test data, and Lot Trace is checked for the saved lot afterwards.

## Challenge

`gpt-6.3-astra`, high, 2026-12-23, one run: 54 findings (23 DEFECT, 10 DECISION, 17 MISSING-EVIDENCE, 4 SUGGESTION). Its own smaller design is the one built: one saved marker per row, one check, one "show marks" flag.

- **Corrected here:** a saved row is known by its own marker, not by position or number (1 to 3, 38, 43); missing numbers are checked first on every row (4, 5); zero counts as a quantity (6); half-typed quantities (7); a new row is judged by what it holds now (8); renaming stays allowed (9); the receipt link (11, 12); the retry key (31, 32); the three reloads and the mark's life (29, 30, 36, 37); text beside the row (39, 40); outcome wording and rollout (14, 48 to 50, 54); extra proof cases (13, 28, 33, 44 to 47).
- **Disproved with evidence:** the private save body is unchanged since June, only renamed (16); `lot_number` is NOT NULL with a not-blank check, so no blank or missing saved number exists (17, 23, 24); the reader and the save apply the same role check and read every lot on the record (18); nothing updates a lot row in place except a deleted receipt clearing its link, which the version covers (21, 34); no writer or screen fills `notes` (25); removing every lot is allowed today (10).
- **Declined or elsewhere:** same-named products are told apart by the marks (26); off-record products are #3941 (27); access is #4475 (19); an unavailable profile is a signed-out user (20); the server's own blank-number message stays as a fallback for odd white space (15, 22); a failed reload already blocks saving (35); release watching is the normal deploy check (52); no past lots need recovery: production holds no spray records and no lots today (read-only count, 2026-12-23) (51).
- **For Mason, not part of this fix:** a question before closing with unsaved changes (41), and a question before deleting a saved lot (42). Both keep today's behavior.

## Open business decisions

None.
