# Dispatch database fixes: Page Access, staffing refresh, license warning — behavior contract

Issues: #3544, #3540, #3541 (follow-ups from #3531). Read at `origin/staging` `1b0c794ce0` and live (read-only) on
2026-12-21: every function replaced here has the same body in the newest migration and on live. This rebuilds the
2026-12-13 contract from branch `claude/dispatch-db-fixes`, which Astra challenged cold (59 findings, all settled) and
Sol reviewed once (one HIGH, fixed as case A5). The behavior is unchanged, so it was not challenged again.

One database PR with two migrations, screens in their own PR after the database is live:

1. `20270430110100_dispatch_page_access_and_license_warning.sql` (parts A and C, which replace the same functions)
2. `20270430110200_staffing_changes_advance_job_version.sql` (part B, independent)

## Established decisions

- Mason 2026-12-13 (#3544): a rep whose Page Access hides the Dispatch Board may not dispatch, reassign or undispatch
  anywhere (Board, wizard, the wizard opened from a job); no notice is sent. The whole-job applicator on Job Detail
  keeps following the Job Schedule page, including the location sync that assignment already causes. `save_job`
  already enforces that page on the server; `assign_job_applicator` now does too (A5).
- Mason 2026-12-13 (#3541): an expired license is **warn only**: anyone allowed to dispatch sees a warning, may
  continue, and it is recorded in history. This replaces the admin-only override in the issue text. Who may dispatch
  is unchanged: before and after this change an admin or a rep may dispatch any job, whichever rep it belongs to.
- Mason 2026-12-22 (#4288): staff may assign or change the applicator on an unfinished job that is already billed
  through its blend ticket, from the Dispatch Board or Job Detail, because the field still has to be sprayed. The invoice
  does not change. Mass Edit keeps refusing billed jobs (Mason 2026-11-21), and a job whose own status is `invoiced`
  stays protected by the billed-job guard (case C4).
- Mason 2026-11-08: activation re-sync does not re-check the license.

## A. #3544 Page Access on dispatch writes

**Facts.** `_require_page_access` (`20270417091500`) accepts `reports`, `sales-reports`, `inventory`, `customers`. The
Dispatch Board key is `dispatch`, Job Schedule is `jobs` (`src/appPages.tsx`). Dispatch rows are written only through
`dispatch_location_with_notices`, `dispatch_job_locations`, `undispatch_job_locations` and the job triggers; clients
have no write grant on the table, and direct writes to `jobs` are closed (`20270429130000`). Live: 3 active reps, none
with `dispatch` hidden, one with `jobs` hidden (already refused by `save_job`).

**Contract.**
- `_require_page_access` also accepts `dispatch` and `jobs`; every other branch is unchanged.
- The three dispatch wrappers check `dispatch`, and `assign_job_applicator` checks `jobs`, after the key, sign-in and
  role checks and before the receipt lookup, lock, write or notice. A refusal writes nothing, and a retry of an
  earlier success after access is removed is refused too.
- Admin passes; a rep passes unless the page is hidden; other roles were already refused by the role gate. Reads
  (`get_dispatched_list`, FieldView) are untouched.
- The call holds the caller's profile row from the check to commit. A page or role change made meanwhile either waits
  for the call, or the call waits for it and then refuses (as `save_job` and `edit_jobs` do).

**Proof (local migrated database, invented data, real roles):**
- A1. When a rep with `dispatch` hidden calls any dispatch route, then `PAGE_ACCESS_DENIED` and no dispatch, history,
  notification, receipt or job-version change.
- A2. When a rep has nothing hidden or only another page hidden, or an admin has `dispatch` in the list, then all succeed.
- A3. When a rep's dispatch succeeded and the page is then hidden, then the same-key retry is refused.
- A4. `customers` still passes an office user; `reports` still refuses one; an unknown page is still refused.
- A5. When a rep with `jobs` hidden calls `assign_job_applicator`, then refused with nothing changed; a rep with only
  `dispatch` hidden may still assign the whole-job applicator.
- A6. When an admin hides the page while a dispatch is open, then the change waits for it; when the change is open
  first, then the dispatch waits and is refused.

## B. #3540 staffing changes advance the job version

**Facts.** Phone completion refuses a stale form when `expected_job_updated_at` differs and then reloads (#3574).
Deleting a crew cascades its dispatch rows without touching those jobs (only a job whose own `ground_crew_id` is that crew already advances, through its foreign key). Activating an applicator inserts dispatch rows
without touching `jobs`. Live: 0 dispatch rows disagree with their location's job.

**Contract.**
- "Open job" = scheduled or in progress, not deleted.
- Deleting a crew advances every open job that still holds a dispatched row for it, before the rows go. Cancelled rows
  and finished jobs do not advance from this rule.
- Activating an applicator advances only the open jobs that gained a dispatch row.
- The advance changes only `updated_at`. No other trigger on `jobs` acts on it (live trigger list, 2026-12-21).
- Concurrency: a crew delete holds the crew then locks jobs, and every dispatch route takes its crews before jobs, so they
  take turns. A job save locks the job then its crew; against a delete of that same crew PostgreSQL may abort one whole transaction; nothing is half-written and the user retries. Accepted.

**Proof:**
- B1. When a crew holding a dispatched row on job A is deleted, then A advances, unrelated B does not, and a completion
  sent with A's old version is refused before any write.
- B2. When activation adds rows on job C only, then C advances and the person's other open job does not.
- B3. When a crew delete and a reassign of the same job run together, in both orders, then each either commits or
  aborts whole, and the job's version still ends newer than the old form.
- B5. When a crew delete overlaps a re-dispatch to that crew on the older route, whose earlier row was cancelled, then
  the delete waits, and the job's version ends newer than the one the dispatch produced.
- B4. The advance leaves applicator, status, stock and other dispatch rows unchanged.

## C. #3541 expired license is a warning

**Contract.**
- Same expiry rule (latest active license before today in Chicago; no license on file is allowed; crews unchecked).
- Without confirmation (false, or null on the older routes; the wizard route keeps refusing null as invalid), a
  dispatch with any expired applicator answers `LICENSE_EXPIRED` naming every expired applicator and date (the
  whole-job route names only the date). Nothing is written, so the saved assignment and history stay intact.
- With confirmation, any active admin or rep allowed on that page proceeds. Each expired location's history row says
  "with an EXPIRED license (date) after a license warning"; the whole-job assignment says the same.
- `assign_job_applicator` sets a transaction-local `app.license_warning_confirmed` around its own update only.
  The license trigger decides once and reports the expiry it let through, which is what history records.
- Assignment history lines are written only by the database functions; signed-in users cannot add them directly.
- The license rows are held from the check to commit on every assignment route.
- The warning reflects the licenses on file when the check runs (Mason, 2026-12-21, relayed by the coordinating
  session: "Yes, that's fine"). A license entered at the same instant counts as entered afterwards; no more locking for it.
  `app.admin_override` is not used, because it also unlocks other guards: a rep's confirmation must not unlock a billed job.
- Retry: the confirmation is part of the request fingerprint, so "continue" uses a new key, and an exact retry returns
  the saved result without a second row or notice.
- Rollout: today's screens keep working. Until the screen PR is live, reps still see "an admin can override", so #3541
  closes only after it.

**Proof:**
- C1. When a rep dispatches two expired applicators without confirming, then refused naming both, prior assignment and
  history unchanged; confirmed: both dispatched, two warning rows; same-key retry: same result, nothing added.
- C2. When a rep assigns an expired whole-job applicator without confirming, then `LICENSE_EXPIRED`; confirmed: assigned
  and recorded.
- C3. Valid and untracked licenses pass without confirming, and no warning is recorded even when the flag is sent.
- C4. After a confirmed assignment the setting is off, and a rep's confirmation does not change a billed job.
- C5. A null confirmation on the older routes counts as no.
- C8. When a signed-in user inserts an assignment history line directly, then it is refused; other history lines still save.
- C9. When a license edit and an assignment overlap, then the second waits: a dispatch saved first keeps its result, and
  one that comes second sees the edited license and warns.
- C7. When the license changes during a confirmed whole-job assignment, then history matches the license the check saw.
- C6. When the job is deleted, then the whole-job assignment is refused with nothing changed, confirmed or not.

## Settled for Luna

- A license inserted between the check and the save gives no warning or history note: accepted by Mason, 2026-12-21. It
  equals entering the license just after the assignment, which has always been allowed.

## Recovery

`scripts/smoke/dispatch-page-access-license-reverse.sql` and `scripts/smoke/staffing-changes-job-version-reverse.sql`
restore the previous bodies byte for byte (R1, proven by applying, reversing and applying again). Neither changes rows.

## Follow-ups already filed

#3703 crew delete erases past dispatch rows; #3704 later activation can refill such a location; #3705 profile deletion;
#3706 crew membership or crew deactivation does not refresh forms; #3707 crew deletion and the Dispatch Board page;
#3708 very old phone builds. New from this rebuild's reviews: Mass Edit (`edit_jobs`) still refuses an expired license
for everyone with no way to continue; `assign_job_applicator` does not apply Mass Edit's billed check.

## Open business decisions

None.
