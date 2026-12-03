# Team Board: announcement expiry, tracked notes, due-date reminders — behavior contract

Issue #2715. Read at `origin/staging` 18a36da6b. Related open PR #2888 edits the same page (`TeamBoard.tsx`, team components) for other #2715 rows.

## Mason's decisions (2026-12-02)

- D1. Announcements expire: they leave the board after their date and stay visible in history.
- D2. Notes and announcements with a due date or an assignee are tracked work (My Tasks, overdue, Workload), like To-Dos.
- D3. Due-date reminders: 3 days before, on the due day, 2 days after ("I approve all except 3. I would like 3 days before, the day of and 2 days after").
- D4. Reminder goes to the assignee; if nobody is assigned, to the creator.
- D5. Reminders stop once the item is checked off or deleted; a reopened item gets its remaining reminders.
- D6. Central time decides "the day".
- D7. A dated announcement's date is its last day on the board. It is never overdue, gets the 3-days-before and day-of reminders (not 2-days-after), and an expired one comes back by editing its date to a later day. Undated announcements stay until checked off or deleted (today's behavior).

## Facts (source)

- `team_notes`: `note_type` in note/todo/announcement, `due_date date`, `assigned_to`, `is_completed`, `deleted_at` (`.claude/schema-registry.json`).
- Board loads every non-deleted note and filters in the browser (`TeamBoard.tsx` fetchNotes). My Tasks and stats already count assigned notes of every type; overdue counts every dated open note, announcements included.
- Only the To-Do column shows a checkbox; Notes and Announcements columns and the Pinned section do not (`TeamBoard.tsx` board view). `complete_team_note` accepts any note type (`20260809130108`).
- `get_team_workload` counts assigned open notes of any type and assigned overdue notes by Chicago date (`20261204110000`, newest body). `operational_dashboard_summary.team_action_items` lists open notes that are pinned, urgent/high, overdue or assigned to the caller (same file).
- Reminders today: none. In-app notifications are `notifications` rows; `related_entity_type = 'team_note'` already opens the note (`NotificationsPanel.tsx`). Cron sweeps are `SECURITY DEFINER` functions scheduled by `cron.schedule` (`20260614145845`).

## Outcome and authority

- **Expiry (D1, D7)** is computed, not stored: an announcement whose `due_date` is before today's Central date is off the board, checked off or not; an open one is "expired" and listed in History. No status, column or job. The board, Pinned & Announcements, My Tasks, stats, Stale Tasks and overdue filters skip expired announcements. History tab gains an "Expired announcements" list. Editing the date forward brings it back (existing edit path, existing permissions: creator or admin).
- **Tracked work (D2)**: a note or announcement with a due date or an assignee shows the completion checkbox on the board like a To-Do. Who may check it off is unchanged (`complete_team_note`: creator, assignee or admin). Announcements are never overdue (D7), so overdue counts, badges and Stale Tasks exclude announcements.
- **Server counts**: `get_team_workload` overdue excludes announcements; open excludes expired announcements. `operational_dashboard_summary.team_action_items` excludes expired announcements and does not treat announcements as overdue. Both re-emitted from their newest bodies with only those predicates changed.
- **Reminders (D3–D6)**: new cron function `send_team_note_due_reminders(p_idempotency_key text DEFAULT NULL)`, `SECURITY DEFINER`, `search_path = public, pg_temp`, EXECUTE revoked from PUBLIC/anon/authenticated (cron only; no screen caller). New ledger table `team_note_due_reminders (note_id, due_date, reminder_kind, recipient_id, sent_at)` with a unique key on `(note_id, due_date, reminder_kind)`. Why a table: `notifications` has no column that can carry a unique "which reminder" key; the ledger makes duplicates impossible even if two runs overlap. RLS on; `authenticated` gets SELECT only, and the one policy admits admins only; no app write path.
  - Today = Central date at run time. A note gets reminder kind `before_3` when `due_date - 3 = today`, `due_day` when `due_date = today`, `after_2` when `due_date + 2 = today` (not for announcements).
  - Only open (`is_completed = false`), non-deleted notes. Recipient = the assignee if active, else the creator if active, else nobody. Dated unassigned items are treated like unassigned To-Dos today: on the board and in overdue counts, not in anyone's My Tasks or Workload; the creator gets their reminders.
  - Candidate rows are read `FOR UPDATE OF team_notes SKIP LOCKED` (a note being edited mid-sweep waits for the next run). Each reminder claims its ledger row (`ON CONFLICT DO NOTHING`); only a claimed row inserts the notification, in one subtransaction, so a failing row is logged and skipped without stopping the others. Notifications are system notices (`created_by` NULL via `notifications_stamp_sender`).
  - Schedule: every hour at :15 (`15 * * * *`), all day (Luna r1: a daytime-only window missed items dated for today after the last run; reminders are in-app, so a night-time notice is harmless), so an item dated, assigned or reopened that day still gets that day's reminder, and a failed run is retried. The ledger stops repeats.

## State and failure

- **Rules that always hold**: at most one reminder per note, due date and kind. No reminder for completed, deleted or undated notes. Expired announcements never show as overdue or as open work.
- **Existing rows**: no data changes. Old dated announcements whose date has passed disappear from the board on deploy and appear under Expired announcements — this is D1. Read-only check before apply: `SELECT count(*) FROM team_notes WHERE note_type='announcement' AND NOT is_completed AND deleted_at IS NULL AND due_date < (now() AT TIME ZONE 'America/Chicago')::date;` (expected small; reported in the PR). The old app (no checkbox on notes) keeps working against the new database.
- **Timing**: two overlapping cron runs → unique key lets one insert win; the other inserts nothing. Due date moved → new `due_date` gives new ledger keys, so the new date's reminders fire; reminders for days already passed are not back-filled. Completed then reopened → later reminder days fire; missed days do not. A day on which every run fails, or an item created after the last run, loses that day's reminder (no late catch-up: it would send "due in 3 days" on the wrong day). Reassignment after a reminder: one reminder per item, day and kind; the new assignee gets the existing assignment notice, which names the due date. Already-sent notices are dated snapshots and stay as sent.
- **Undo/history**: the ledger is the record of what was sent. Soft-deleting a note keeps its ledger rows (a restored note does not repeat sent reminders); a hard delete cascades them.
- **Rollout**: the migration applies before the page deploys (staging-first process); between the two, old pages show past announcements as before while server totals already exclude them. Rollback stops the cron job first and keeps the ledger.

## Delivery

One PR to `staging`: the screens do not call anything new in the database (expiry and tracked rules are computed on the page; the RPCs keep their signatures), so no database-first split. Migration written, never applied by this session. Sol required (migration path).

## Proof cases

1. When an open announcement is dated yesterday (Central), then it is absent from the board, Pinned & Announcements, My Tasks and the overdue count, and listed under History › Expired announcements. (Unit test + local walkthrough.)
2. When that announcement's date is edited to tomorrow, then it is back on the board. (Walkthrough.)
3. When a note (type note) has a due date or assignee, then it shows a checkbox on the board, counts in My Tasks for its assignee and in Workload open/overdue. An undated, unassigned note shows no checkbox. (Unit test + walkthrough + SQL on `get_team_workload`.)
4. When a todo is due today+3, today, or today−2, then one run creates exactly one notification of the right kind for the assignee (creator if unassigned); a second run creates none. (SQL test, local DB.)
5. When the item is completed, deleted, undated, or its recipient inactive, then no reminder. (SQL test.)
6. When an announcement is due today−2, then no `after_2` reminder; due today+3 and today send. (SQL test.)
7. When an authenticated user calls `send_team_note_due_reminders` or reads/writes `team_note_due_reminders`, then it is denied (non-admin read denied). (SQL test as `authenticated`.)
8. Workload: an expired assigned announcement adds 0 open and 0 overdue; an assigned announcement due today adds 1 open, 0 overdue; an undated assigned announcement adds 1 open; an overdue assigned note adds 1 and 1. Dashboard `team_action_items` drops the expired pinned urgent announcement and keeps a current one. (SQL as a signed-in admin, local DB.)
9. When a checked-off announcement is past its date and "Show completed" is on, then it is still off the board. (Unit test.)

## Open business decisions

None (D1–D7 above).

## Challenge settlement (Astra `gpt-6.2-astra` high, 2026-12-02, 58 findings)

- Fixed in the contract and build: #4 completed past announcements off the board; #11 counts keyed on the Central date; #13 every new checkbox gets the real `canComplete`; #15 no Overdue/Due soon badge on expired cards; #27 SELECT grant + admin policy; #32 hourly schedule; #35 inactive assignee falls back to creator; #38 `SKIP LOCKED`; #40 per-row subtransaction; #46 soft delete keeps ledger; #20 workload proof covers open and overdue.
- Settled by evidence: #1 dated unassigned items follow unassigned To-Dos (`myTasks` filters `assigned_to`, `TeamBoard.tsx`); #8 undated announcements survive (`due_date IS NOT NULL` inside the `NOT (…)`); #19 exclusion sits in `WHERE` before `LIMIT 10`; #29/#31 `notifications_stamp_sender` stamps NULL for system inserts (20261027080300) and the only other insert trigger fires for `delivery_assigned` only (20270311120000); #39 claim and notice share one subtransaction; #50 newest bodies are 20261204110000 (search of every migration) and the preflight pins their md5.
- Settled from Mason's answers (no new question): #3 undated unassigned announcements keep today's behavior (D7); #5–#7 the Expired list is the current set and editing the date is the way back (D7); #33/#34/#36/#37/#43 follow D3–D5 as written in State and failure.
- Declined: #12, #21–#26, #55 are pre-existing board behavior this change does not touch; #47 the idempotency parameter is required by the RPC rule and documented as unused; #57/#58 are what this design already does.
- Remaining proof (walkthrough and SQL) is recorded in the PR.
