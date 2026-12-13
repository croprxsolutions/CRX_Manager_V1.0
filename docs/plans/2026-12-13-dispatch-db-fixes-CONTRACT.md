# Dispatch database fixes: Page Access, staffing refresh, license warning — behavior contract

Issues: #3544, #3540, #3541 (follow-ups from #3531). Read at `origin/staging` `7846bdc97e` and live
(read-only) on 2026-12-13. Stamped after `20270424030000_guard_online_phone_job_completion` (v0.4.0, live
Mon 2026-12-14); no PR opens before v0.4.0 is live. Three independent migrations, one PR each, in this order:
#3544, #3540, #3541 (Astra suggestion: separate acceptance and rollback per fix).

## Established decisions

- Mason 2026-12-13 (#3544): a rep whose Page Access hides the Dispatch Board may not dispatch, reassign or
  undispatch anywhere (Board, wizard, the wizard opened from a job); no notice is sent. Whole-job applicator on
  Job Detail keeps following the Job Schedule page, including the automatic location sync that assignment
  already causes (`_sync_job_location_dispatch_on_applicator_change`, existing behavior). Sol round 1 (HIGH)
  showed the server did not enforce that page, and part C lets reps confirm an expired license there, so
  `assign_job_applicator` now refuses a rep with `jobs` in `denied_pages` before any receipt (proof A5).
- Mason 2026-12-13 (#3541): an expired license is **warn only**: anyone allowed to dispatch sees a warning,
  may continue, and it is recorded in history. Replaces the admin-only override.
- Mason 2026-11-08: activation re-sync does not re-check the license.

## A. #3544 Page Access on dispatch writes

**Facts.** `_require_page_access(p_page)` (live, `20270417091500:54`) accepts `reports`, `sales-reports`,
`inventory`, `customers`; admin passes; office passes only for `customers`; any other non-rep is refused; a rep
is refused when `denied_pages` holds the key. The Dispatch Board key is `dispatch` (`src/appPages.tsx:211`, no
legacy alias in `src/lib/pagePermissions.ts`). Public dispatch writes: `dispatch_location_with_notices`,
`dispatch_job_locations`, `undispatch_job_locations` (all `SECURITY DEFINER`, granted to `authenticated`);
the table itself has no client write policy (RPC-only writes, `20260707020000:84`).

**Contract.**
- `_require_page_access` re-emitted with `dispatch` added to its accepted list; every other branch unchanged
  (office/customers exception kept).
- Each of the three public wrappers calls `PERFORM public._require_page_access('dispatch')` right after its
  key/auth checks and **before** its receipt lookup, lock, write or notice. So a refused call writes nothing,
  and a retry of an earlier success after access is removed is refused too (Astra #1: refusal wins).
- Roles: admin passes; rep passes unless `dispatch` is denied; null or old `denied_pages` without `dispatch`
  pass; applicator/office/crew were already refused by the role gate, and their reads (`get_dispatched_list`,
  FieldView) are untouched.
- In-flight: the check runs at the start of the call; a permission removed while a call is already past it
  does not stop that call (Astra #12; same as every other Page Access check).
- Screen (later PR): Job Detail hides its Dispatch button for a rep without the page; a refusal on an open
  screen shows "You no longer have access to the Dispatch Board" (generic `PAGE_ACCESS_DENIED` handling).

**Proof (local migrated DB, invented data, real roles via `request.jwt.claims`):**
A1. Rep with `dispatch` denied: wizard, reassign, remove and both legacy RPCs each refused `PAGE_ACCESS_DENIED`;
    no dispatch, activity, notification, receipt or job-version change.
A2. Rep without it, rep denied a different page (`denied_pages` is NOT NULL, so a null list cannot occur), admin with `dispatch` in `denied_pages`: all succeed.
A3. Rep succeeds, then `dispatch` is denied, then the same key is retried: refused.
A4. `_require_page_access('customers')` still passes an office user; `reports` still refuses one.

## B. #3540 staffing changes advance the job version

**Facts.** Phone completion refuses a stale form when `expected_job_updated_at` differs
(`20270424030000:379`); the phone reloads on `JOB_CHANGED_SINCE_LOADED` (#3574, merged). Crew delete
(`GroundCrewsManager.tsx:129`, direct table delete under RLS admin/rep) cascades its dispatch rows
(`20260626120000:33`) and never touches `jobs`. Activation (`_sync_job_location_dispatch_on_applicator_qualify`,
live) inserts dispatch rows without bumping jobs and locks jobs `FOR UPDATE` without `ORDER BY`. Live:
0 dispatch rows whose `job_id` disagrees with their `job_field_id`'s job; index on `crew_id` exists.

**Contract.**
- "Open job" = `status IN ('scheduled','in_progress') AND deleted_at IS NULL` (the dispatch rule).
- Crew delete: a `BEFORE DELETE` row trigger on `ground_crews` (`SECURITY DEFINER`, fixed search_path) locks the
  open jobs holding a `dispatched` row for that crew (`ORDER BY id FOR UPDATE`), then bumps
  `updated_at` only for jobs that still hold one after the lock (Astra #37). Cancelled/completed rows do not bump
  (Astra #43).
- Activation: re-emitted to lock `ORDER BY id`, insert with `RETURNING job_id`, and bump only those jobs
  (Astra #36, #38).
- The bump is a plain `UPDATE jobs SET updated_at = now()`; on the live trigger list it changes no assignment,
  status or stock (license, status, stock and sync triggers all key on columns this update leaves unchanged;
  proven in B4).
- Concurrency: a crew delete holds the crew row before the trigger locks jobs, and the dispatch wrapper locks
  jobs before share-locking the crew, so the two can deadlock on the same crew+job (Astra #33). Accepted:
  PostgreSQL aborts one transaction whole, nothing is half-written, the user retries; proven in B3. Same for
  activation vs. assignment (Astra #35, pre-existing, KI-28 header).
- A crew member whose crew was deleted gets "not authorized" instead of the stale-form error (Astra #39):
  still refused before any write.

**Proof:** B1 crew holding a dispatched row on split job A deleted: A advances, unrelated B does not, A's old
form is refused. B2 activation inserting rows on job C only: C advances, the person's other open job does not.
B3 crew delete vs. reassign of the same job in two sessions, both orders: both commit or one aborts whole
(no partial rows). B4 a bump leaves `applicator_id`, status, dispatch rows and stock rows unchanged.

## C. #3541 expired license = warning (separate PR, then the screen PR)

**Facts.** `dispatch_job_locations`, `dispatch_location_with_notices`, `assign_job_applicator` (wrappers) and
the two impls all refuse `p_license_override` for non-admins. The impl raises on the first expired applicator
only. `assign_job_applicator`'s impl sets `app.admin_override` around its `UPDATE jobs` and logs
"(license override by admin)". `app.admin_override` also unlocks order status transitions, so it is NOT
widened to reps. Job Detail saves an expired assignment by saving the job without the applicator, then calling
`assign_job_applicator` with the flag (`src/lib/jobSaveHelpers.ts:19-38`), so `save_job` needs no flag
(Astra #14). Live: 0 active licenses without an expiry.

**Contract.**
- Same expiry rule (latest active license before today in Chicago; untracked = allowed; crews unchecked).
- Without the flag (false or null, `COALESCE` everywhere, Astra #20; `dispatch_location_with_notices` keeps
  refusing an explicit null with `INVALID_LICENSE_OVERRIDE`, which is stricter and writes nothing), a dispatch with any expired applicator
  raises `LICENSE_EXPIRED` naming **every** expired applicator and date in the request (Astra #16); a screen
  shows all of them and one "Continue anyway" re-sends with the flag (new idempotency key: the flag is in the
  fingerprint, Astra #51).
- With the flag, any active admin or rep proceeds; each expired location's activity row reads
  "... dispatched to applicator X with an EXPIRED license (date) after a license warning". `assign_job_applicator`
  logs "Job assigned to X with an EXPIRED license (date) after a license warning" and sets a new transaction-local
  `app.license_warning_confirmed` only around its own `UPDATE`, reset right after (Astra #21);
  `_enforce_applicator_license` accepts either setting.
- A license renewed or changed between warning and continue: history records the date seen at save time
  (Astra #18); a field reassigned meanwhile follows the existing last-writer rule (Astra #19, unchanged).
- Rollout: until the screen PR lands, reps still see today's "an admin can override" message (Astra #56); the
  issue closes only after the screen PR is live.

**Proof:** C1 rep, two expired applicators in one wizard call without the flag: refused naming both; with the
flag: both dispatched, two warning rows. C2 rep `assign_job_applicator` expired with flag: assigned, job row
applicator set, activity says warning; without: `LICENSE_EXPIRED`. C3 valid and untracked licenses pass without
the flag. C4 `app.license_warning_confirmed` is false after the call (no leak to a later statement).

## Settled Astra findings (cold challenge 2026-12-13, gpt-6.3-astra high, FINDINGS 59)

Fixed in this contract: 1-5, 11, 14 (disproved by `jobSaveHelpers.ts`), 16, 20, 21, 24, 36-38, 43, 47, 51, 56.
Disproved: 48 (0 mismatched rows live), 54 (`_send_dispatch_location_notice` only inserts `notifications` /
`failed_notifications` rows in the same transaction), 28 (0 null expiries live), 41 (#3574 reloads the form).
Accepted with proof: 33, 35 (deadlock aborts one whole transaction), 39, 12.
Kept as existing rules (no change requested): 19, 25-27, 29, 30, 34, 52, 53.
Named follow-ups (rare; filed 2026-12-13): 42/43/55 crew delete erases historical dispatch rows (#3703);
44 cancelled row removed by crew delete lets a later activation refill the location (#3704); 45 profile deletion
cascades dispatch rows, profiles are deactivated in practice (#3705); 46 crew membership or crew deactivation does
not advance the job version (#3706); 7 crew deletion by a rep without the Dispatch Board page (#3707); 40 old phone
builds without `expected_job_updated_at` (#3708).
Remaining evidence items (6, 8-10, 13, 15, 22, 23, 31, 32, 49, 50, 57, 58) become the proof cases above or the
PR's `## Proof`; none needs a business answer.

## Open business decisions

None. #7 (may a rep without the Dispatch Board delete a staffed crew?) is rare and filed as a follow-up for
Mason rather than blocking.
