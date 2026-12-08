## 2026-12-08 — B7 close prompt: Sol round 3 MED and LOW follow-ups

**Severity:** MED/LOW (Sol B7 round 3 on `8857f8728`). **Area:** Bookings / rollover / close prompt. **Status:** OPEN, deferred (Taha 2026-12-08, ship B7 Tue). **Owner:** Taha. **Tracked:** B7 follow-up.

Data and locking:
- M5: a deleted, never-sent successor closed by application blocks a pre-B7 sibling with the "sent or drawn on" wording.
- M6: on pre-B7 sibling data, one key used through two successors can replay the first's close receipt.
- M7: a close racing the successor's first Send can answer "send first" though the Send just committed (retry works).
- M8: after a rollback and re-apply, a blank copy of a finished booking can't be told from a missing one.
- M9: at REPEATABLE READ, two concurrent rollovers of one booking can both create drafts (the app runs READ COMMITTED).
- M10: the season check refuses only a NULL, not a same or earlier season.
- M11, M12: the pre-existing prorate and $0-price items (`2026-12-08-rollover-prorate-and-missing-price.md`) can also weaken the stale-copy check.
- M13: a legacy line with no section is not copied.
- M14: the release preview lists products from current lines only (holds are rebuilt from lines, so this needs legacy data).
- M15: a draft source with a scheduled job shows no reminder on its successor.
- M16: a sent successor that later expires drops the reminder while the old booking is open.
- M21: the migration locks the link table before installing the quotes triggers; apply in a quiet window.

Screen:
- M17, M18: rare read races (a stale opening read; a close reply after the booking left and came back).
- M19: the same-key retry covers only a lost reply with no error code.
- M20: an open-work refusal relies on the follow-up read to show the blocker.
- L22: a Roll over refusal can toast on the next booking if the user moves on first. L23: a booking moved back to draft and re-sent can reopen the dialog. L24: "Open since" for pre-B7 bookings comes from `sent_at`. L25: the once-only refusal suggests changing a successor that was deleted. L27: 0.004 shows as 0.

Proof:
- L26: the provers hard-code the candidate file names; update them in the same change as the merge restamp. L28: the gap checks count any refusal, not the expected code.

Luna round 10 (on `a48805f1a`, after the rolled-over money fix): its 4 HIGHs are Sol round 3's H1–H4, already accepted; 14 of its 15 MED/LOW are the items above. One is new:
- N1: a sales rep may roll over another rep's booking, but only the old booking's own rep or an admin is offered the close or may run it, so the rep who rolled it over must ask them (the old hold stays until then).
