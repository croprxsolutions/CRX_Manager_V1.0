# Contract: the phone keeps an entry through Reload loads and through a lost answer

**Today.** "Reload loads" starts the tank over even when the same tank on the same mix is still offered. A save whose answer was lost keeps its retry key and first readings only while the form is open (Mason, 2026-12-09, PR #3340), so after closing or reloading, the same work can be entered again as a second entry. Mason approved improving this on 2026-12-29. No database change: a field work receipt does not expire.

## Reload loads (and a reopened entry)

1. The picked choice (load, sprayed revision, current revision, rig) is still offered: tank, acres and finish stay.
2. The mix changed (the load is offered, that choice is not): the tank and its finish are asked again, the acres stay.
3. The tank is gone: the tank starts over.
4. The tank now has an up-to-date finish: it replaces a typed one.
5. Nothing was picked: typed acres stay.
6. A confirmation tick stays only while the numbers it confirmed are unchanged.

## A save with no answer

7. At most one unanswered save is kept per applicator, job and field. Before a request is sent, the phone stores its retry key, the time sent, the exact request, the form answers it came from, and the names of the tank, crew and questions. It is apart from the typed draft. A refusal of that first try removes it, also when the form is already gone.
8. While one is unanswered the form is locked. The answers show as they were sent and cannot be changed, also when the load or crew list no longer offers them. The screen says the entry may already be saved and offers "Send again" and "Discard". A first try still on its way from the open form is not yet called unanswered.
9. "Send again" sends the same request with the same key, also after closing, reloading or a phone time zone change. The database then returns the first save and records nothing twice. It waits for no load list and no tick: nothing on the screen can have changed since the applicator ticked the rate for this very request.
10. Saved, including "already saved", clears it. A refusal clears it on a resend only when `save_field_work_pass` raises it solely after it has looked for the first try's receipt (`NOT_SAVED_REFUSALS`, checked by a test against the newest migrations). The form then unlocks with the same answers, to correct and save as a new entry with a new key. Every other answer keeps it locked, with the database's reason when it gave one: the `FIELD_PASS_` and `FIELD_WORK_` refusals raised before that look, sign-in errors and lost answers. An ended sign-in says to sign out and in again, and that the entry is kept on this phone; the same person finds it there, nobody else does. The stored entry notes that it was sent again, so a first try refused late, in this tab or another, does not clear it.
11. "Discard" says to check Saved work entries first and removes only the entry shown. It waits until that list was read again after the lost answer. If the list cannot be read, Discard is offered and the screen says the list may be out of date.
12. Every screen reads the one stored copy, so a late answer or another tab updates a form reopened since. An unlock the applicator did not cause is said, and the list is read again.
13. A request is kept for 24 hours from when it was sent. That is checked on every read and before every send; an expired one is removed from storage and, on an open form, its answers go back as a new entry with a warning. A field opened again more than a day later starts blank, because the typed draft is a day old too.
14. Just before a first send the phone looks again: if another tab has put an entry there, nothing is sent and that entry is shown. Answers typed here stay in the draft.
15. If the phone's storage refuses the request, saving is not blocked. The request is held in memory while the app stays open, and the screen says not to close the app, also while the first try is still on its way.
16. A success or Discard clears the typed draft only if it is still exactly what was sent, so newer typing in another tab stays.
17. What is read from storage must pass the checks made for a new save, as of the time it was sent, and hold a key, exact times, the tank and its size. Anything else is removed and the typed answers are still restored. A resend is judged by the time it was sent too, so a phone clock set back does not stop it. If only the kept form answers are unreadable, the entry can still be sent again or discarded.
18. The job list showing a saved entry changes nothing by itself: the phone cannot tell which entry is this one. Sending again is safe.

## Accepted limits

- **Two tabs saving within the same few milliseconds** can both find no kept entry, and both send. The later one takes the slot; both can be recorded. The office's same-day check catches it, as today.
- **The same field open in two tabs, with different answers in each** (Astra round 3, findings 2, 3 and 5). Saving in one tab replaces a newer typed draft from the other; a refused resend puts its own answers over a newer draft; and an entry one tab holds only in memory hides one the other tab stored, so both can be sent. The office's same-day check catches a double entry. What can be lost is typing that was never sent.
- **Leaving the field while the first try is on its way and coming back before the answer is lost:** the saved-entries list is the one read on coming back, so Discard can be offered on a list read before the save finished.
- **A resend skips today's tank and acreage checks** (Astra round 2, finding 7: refused). A resend has to be the same request to be recognized as the first one; checking it against newer figures, which may already include it, would stop the very retry that prevents a double entry. The database accepts tank differences on purpose (20270419170000) and the office review catches them, as it does today while the form stays open.
- **A request that reaches the database late**, after a resend was refused, can still be recorded. The same-day check catches it.
- **In memory only** (rule 15): closing the app loses the request, which is why the screen says not to.

## Not changed

Database functions and rules, who may save, tank and acreage checks on a new entry, the mixer tablet, `useFormDraft`.

## Proof

Unit tests for the storage check and the refusal rule (also against the migrations); page tests for 1-5 and 7-17; one browser test with the real local database (`applicator-phone-keeps-entry.spec.ts`).

## Moved onto Dev, 2026-12-31: findings and answers

One Opus security review on `12734cbfbe`: 0 BLOCKER, 0 HIGH, 0 MED, 6 LOW.

- **Fixed:** "a closed job already used this tank" (`FIELD_LOAD_FILED_TANK_OVERDRAWN`) also unlocks the form, and a test now fails when such a refusal
  is missing from the list; expired entries leave the phone when its page opens, also for a field nobody opens again.
- **An app update within the 24 hours** must keep building the same request from a kept entry: noted beside the type.
- **A kept entry whose job has left the phone's list** is not shown: on Mason's private findings list.
- **Full storage and two tabs open** can lose the note that an entry was sent again (rule 10). Accepted: the same-day check catches a double entry.

Luna on `38ebe3f30c`: 0 BLOCKER, 0 HIGH, 2 MED, 1 LOW. One is about the phone: with full storage and the same field open in two tabs, sending from one can clear what the other kept (MED). Accepted with the full-storage case above: a stored entry must be exactly what was sent, or nothing.

Sol, advisory, on `9a5cda9b22`: 0 BLOCKER, 0 HIGH, 12 MED, 6 LOW. Eleven are about the phone:

- **Fixed, with a test:** a first try refused late never clears an entry that was sent again (1), as rule 10 says; some refusals still did.
- **The same field open in two tabs** (2, 3, 4, 5): accepted above. The office's same-day check catches a double entry.
- **A kept entry whose job has left the phone's list** (6): as above, on Mason's private findings list. **An app update within the day** (8): as above.
- **An entry a day old can come back as an ordinary draft** if the app went to the background while it was being sent (7): saved entries are listed on
  the same screen and the same-day check covers the rest.
- **A kept copy altered in the phone's storage** (9): the database refuses it. **Earlier gallons that change by less than the warning shows** (10): the
  number confirmed is the number shown. **Another time zone** (13): the exact moment is what is sent; the words follow the phone, as everywhere.
- **The test of refusals reads one named helper** (16): a new helper would be added to it with the migration that adds it.

Luna, second round, on `f6d306b22c`: 0 BLOCKER, 0 HIGH, 3 MED, 1 LOW. No code change.

- **An app update within the day** (1): as above.
- **The reason for a refusal is not kept through a reload** (2): the entry stays locked and safe, and sending it again is refused with the same reason.
- **A phone clock that jumps ahead by a day** (3) ends the wait early: accepted. The warning says to check Saved work entries first, and the same-day check
  catches a double entry.
- **The browser test leaves its invented rows** in the local test database (4): as for the other local walks.
