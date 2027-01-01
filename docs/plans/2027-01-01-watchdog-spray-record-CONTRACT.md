# The Watchdog reads the spray record of a job finished with Complete Job

Found in the field work's own list on 2026-12-30. One migration, `20270507170000_watchdog_reads_the_spray_record.sql`, with its own undo. It changes no stored row, price, stock or who may do what. Both warnings stay warnings. The check of all jobs runs when somebody presses "Run sweep" on the Watchdog page or posts all clean invoices in the Office Cockpit; the check of one job runs when its page opens. Opening the Watchdog page or the Cockpit only reads the warnings on file.

**What an open warning holds back, as today:** the Office Cockpit leaves a job's invoice out of "post all clean" while the job has any open warning. So a new warning, also a false one, keeps its invoice out until somebody looks and dismisses it. The invoice can still be posted on its own page.

A job's acres and a day are on the spray record that Complete Job files. As-applied entries may be there too, and may cover only part of the job, or none of it. A tank job has no such record: its passes are its record, and it reads as before.

What the record says is not always what was done:

- **The day** is the one typed on the office form in `Dev`. The phone sends no day, and neither does the older office form. The record then takes the day Start was tapped, else the scheduled day. So a job sprayed on the 10th and recorded on the 20th can carry the 20th.
- **The acres** are the ones typed for each field. A field that was not sent is filed at its planned acres, or at its total acres when the plan is blank. The phone sends only the fields on its card.
- Nothing on the record says whether somebody confirmed either one.

So the record only ever adds a warning. It takes none away, and it takes no warning's place.

## Both warnings

- **Every line that today's check gives stays word for word**: the same text, details and key. The two queries that write them are the earlier ones, unchanged.
- The record gives a line only for a job (acres) or a job and field (re-entry) without such a line.
- **A line by the record has a key of its own**, the earlier key with `:record` at the end. So when somebody dismisses it and as-applied entries later show a real one, the real line shows, not dismissed.
- A record line goes at the next check when it no longer applies, or when a real one comes, as the other lines do. A dismissed one stays on file, out of the list. The screens show both kinds by their type and text, and never read the key.

## "Acre Divergence"

- Today's check never looks at a job finished with Complete Job without as-applied entries. Such a job, or one whose entries fit its fields, is now also checked by the acres on its record, with the same limit. Those are the acres the stock and the bill use.
- The work this comes from had the rule "the as-applied entries count only when no record has acres", so a record could take a warning away. **That rule is given up.** The record cannot tell typed acres from filed ones: an unsent field is filed at its plan, and the plan can be edited afterwards. Two reviews found a real warning hidden that way. A warning that turns out false can be dismissed.
- A field filed at 0 still counts among the fields' acres, so a job finished without it is named, as it is for as-applied entries.
- A record line says where its number is from: "Job 12: acres on the spray record (120) diverge 25.0% from field acres (160.00)". Its details have `acres_source`: `spray_record`.

## "REI Not Cleared"

- Today's rule is a field's as-applied entry, else the job's schedule.
- Only a field without a line by that rule is also compared by what was recorded: the entry, and the record's day where it is another day; the schedule only for a job with neither. The record's day may only be the day somebody recorded the job, so it never takes a real line's place. Example: a 48 hour product sprayed the day before stays named, although a 4 hour job from last month was recorded today.
- Of several jobs found by what was recorded, the one with the fewest hours between shows. Of several with the same hours, also several at 0, the one with the longest re-entry time shows, then the first product by name. (A line by today's rule keeps picking either one, as it does now.)
- A record line says what it goes by: "Job 12, field "North": REI from job 9 (the product, 48 hours) may be open by the day on the spray record".
- A record day before 2020, or later than tomorrow, cannot be right and is left out, as if the record had no day. One such record does not stop the check. The added query also leaves out an entry's day outside the years 2000 to 2099, the years a scheduled day may have.
- Two cases that an earlier version of this change cleared therefore stay flagged: jobs scheduled a day apart whose records say 30 days apart, and a job scheduled first whose record says it was sprayed second.
- A job before with an entry for part of the field on June 1 and a record of June 3 counts from June 3, when that is before the job at hand. When its entries show this field sprayed only after the job at hand, it does not count, as today.
- The time of day stays the scheduled time, or midnight when there is none: the record holds no time. On the record's own day two jobs are in the order they were scheduled. That holds for an entry of the job before on that day too, whatever its time. The hours between read 0 when the times of day are the wrong way round.
- A field the entries leave out was taken as not sprayed. When the record says it was sprayed, it now counts, on the record's day. So does a field of a job whose entries show no spraying at all, such as the weather only. An older record does not say what was sprayed: its day counts only for a job without entries.
- A field filed at 0 acres counts too. The 0 can mean "not sprayed" or "left blank", and nothing on the record tells them apart ([logbook contract](2026-12-25-logbook-multi-field-CONTRACT.md), rule 2). A false warning can be dismissed; a hidden one cannot be seen. When the job has any as-applied entry, also one with only the weather, a field filed at 0 does not count by the record. It then reads by today's rule alone, so no warning that shows today is lost.

## What the first check adds

- Acre warnings, for finished jobs that were planned or sprayed for part of a field.
- Re-entry warnings, for jobs whose record days are close though their schedules were not. Some will be false. The ordinary case: two jobs on one field, sprayed weeks apart, and both recorded late on one day.
- Every other warning reads as before, word for word.

This counts them before an apply. It only reads. Press "Run sweep" on the Watchdog page first, so that the warnings on file are today's. The first number is exact. The second is an upper limit, because it goes by whole days and counts dismissed lines too. The proof runs it on its own data and compares it with what comes.

```sql
WITH filed AS (
  SELECT j.id AS job_id, j.job_date, j.applied_acres, ar.id AS record_id, ar.sprayed_revision,
         CASE WHEN ar.application_date BETWEEN '2020-01-01'::date AND (now() AT TIME ZONE 'America/Chicago')::date + 1 THEN ar.application_date END AS day
  FROM public.jobs j
  LEFT JOIN LATERAL (
    SELECT r.id, r.application_date, r.sprayed_revision FROM public.application_records r
    WHERE r.source_type = 'job' AND r.source_id = j.id AND r.job_applied_record_id IS NULL
    ORDER BY (r.sprayed_revision IS NULL), r.created_at, r.id LIMIT 1
  ) ar ON true
  WHERE j.deleted_at IS NULL AND j.status IN ('completed', 'invoiced')
), acres AS (
  SELECT f.job_id FROM filed f
  CROSS JOIN LATERAL (SELECT sum(x.acres) AS acres FROM public.application_record_fields x WHERE x.application_record_id = f.record_id) r
  CROSS JOIN LATERAL (
    SELECT sum(b.acres) AS acres, count(*) = count(*) FILTER (WHERE b.acres > 0) AS known
    FROM (SELECT COALESCE(s.override_acres, s.measured_acres, s.total_acres) AS acres
          FROM public.job_fields jf JOIN public.fields s ON s.id = jf.field_id WHERE jf.job_id = f.job_id) b
  ) t
  WHERE f.sprayed_revision IS NOT NULL AND r.acres > 0 AND t.known AND abs(r.acres - t.acres) / NULLIF(t.acres, 0) * 100 >= 10
    AND NOT (f.applied_acres > 0 AND abs(f.applied_acres - t.acres) / NULLIF(t.acres, 0) * 100 >= 10)
), days AS (
  SELECT f.job_id, jf.field_id, COALESCE(f.day, f.job_date) AS day FROM filed f JOIN public.job_fields jf ON jf.job_id = f.job_id
  UNION
  SELECT f.job_id, jf.field_id, e.application_date
  FROM filed f JOIN public.job_fields jf ON jf.job_id = f.job_id JOIN public.job_applied_records e ON e.job_id = f.job_id
), waits AS (
  SELECT c.job_id, max(p.rei_hours) AS hours FROM public.job_chemicals c JOIN public.products p ON p.id = c.product_id WHERE p.rei_hours > 0 GROUP BY c.job_id
), entry AS (
  SELECT DISTINCT d.job_id, d.field_id
  FROM days d JOIN days o ON o.field_id = d.field_id AND o.job_id <> d.job_id JOIN waits w ON w.job_id = o.job_id
  WHERE o.day <= d.day AND d.day - o.day < w.hours / 24.0 + 1
    AND NOT EXISTS (SELECT 1 FROM public.watchdog_flags f WHERE f.natural_key = 'rei_not_cleared:job:' || d.job_id || ':field:' || d.field_id
                      AND NOT EXISTS (SELECT 1 FROM public.watchdog_flag_dismissals x WHERE x.flag_id = f.id))
)
SELECT (SELECT count(*) FROM acres) AS acre_warnings, (SELECT count(*) FROM entry) AS re_entry_warnings_at_most;
```

## Known gaps

- **A dismissed line stays dismissed when its text changes.** Each kind of line is one for each job and field (acres: for each job). When somebody dismissed it, a later finding of the same kind, such as another job before it, changes its text and does not bring it back. That is how it works today too. Only a finding of the other kind shows.
- A record finding beside a line of today's rule is not shown, also when that line is dismissed.
- Acres that were typed and are right do not clear a warning by entries that cover part of the job. Somebody has to dismiss it or complete the entries, as today.
- After the undo, a record line that was dismissed stays on file as dismissed. The others go at the next check.
- Two jobs with the same scheduled day and time, and the same record day, give no line: nothing says which came first. That is how it works today too.
- Complete Job files one record for a job. Should a job have two, the earliest one that kept the sprayed acres is read, and the bill refuses such a job.
- An entry dated some hundred thousand years ahead still stops the check of all jobs, as it does today. It can also stop the check of one job beside it, depending on the order in which the database joins today's query. The added query never stops on it.
- The times are compared as local clock times. Across the night the clocks go forward, two sprays 23 hours apart count as 24, as they do today.
- A finished job whose only entry is the weather and whose record is an older one has neither a day nor a schedule to add a line by. It reads by today's rule alone.
- The start and end times on the completion (`job_applied_info`) are not read, only the record's day.
- A mark on the record that somebody confirmed the day could later let a typed day take a warning away. That is a follow-up, not part of this change.

## Delivery

After `20270507130000`. The check's body is private since `20270507090000`; only `refresh_watchdog_flags` calls it, and its name, arguments, answer, owner and grants stay. The migration refuses unless the check is exactly the body, owner, settings and grants `20270507130000` left, and the function that finds the record is exactly the reviewed one. The undo locks the migration ledger, and refuses unless the check is exactly what this file wrote, and while any later migration is in the ledger.

## Proof cases

`node scripts/smoke/prove-watchdog-spray-record-real-schema.mjs` (Docker, network off), before and after the apply, with jobs finished by the app's own function:

- When a job is finished on 120 of 160 acres without entries, or with entries that fit, then the acre warning shows 120; at 155.5 none shows.
- When the entries are off, then their warning stays, whatever was typed, filed unseen or planned afterwards. Older records and a tank job read by their entries, as before.
- When two jobs were sprayed a day apart and scheduled 30 days apart, then the re-entry warning shows.
- When a job was recorded 10 days late with no day sent, or started two days before it was sprayed, then the warning on the job after it stays. So do the two cases named above.
- When a 48 hour job was sprayed the day before and a 4 hour job was recorded late on the same day as this one, then the 48 hour job stays named.
- When a 4 hour job scheduled at 14:00 and a 48 hour job at 8:00 have the record day of a job at 8:00, then the 48 hour job is named.
- When the job before is deleted or in progress, or this one is, then no line shows. When both are invoiced, both warnings show. When a field's acres are not known, no acre warning shows. When a job has two records, the earliest counts.
- When the job before has an entry for one day and a record of a later one, then the later day counts if it is before the job at hand.
- When the job before has an entry at 9:00 on this job's record day, then this job has the warning if the other was scheduled first, and not if it was scheduled after.
- When a field was filed at 0, typed or because its plan was blank, then its re-entry warning stays. When the job before filed it at 0, then its record's day counts without an entry, and not with one, also with only the weather.
- When two jobs 30 days apart by schedule were recorded on one day, then the later by schedule has the warning and the other does not.
- When the entries leave a sprayed field out, or hold only the weather, then the record's day counts. With an older record it does not.
- When a record line was dismissed and entries then come in that show a real one, then the real line shows, not dismissed, for acres and re-entry. When a record line no longer applies, then it goes.
- When a record has the year 294276, 2019 or next week, then the check goes on without that day. The first day that counts is 2020-01-01 and the last is tomorrow in Chicago, whatever the session's time zone.
- When a job beside this one, without a re-entry product, has an entry of the year 5874897, and today's query goes on in the check of this job, then the added query goes on too.
- When an admin names another limit than 10, then the record's acres go by it.
- When the earlier body and this one check everything in the proof, then every line of the earlier one is there word for word, of both warnings, and what came has its own key.
- When 1,200 random jobs, four on a field with eight re-entry times, and 600 jobs with random acres are checked, then each whole line is the one worked out apart from the check. When 60 of them are then checked one by one, every line is the same whole line again.
- When the count above runs before the apply, then its first number is what comes, and its second is not less than what comes.
- When another warning is on file, or one was dismissed, then it reads the same.
- When an applicator, a driver or a signed-out caller runs the check, or anybody signed in calls the private body, then it is refused. A sales rep may run it.
- When 4,000 more finished jobs with four products and three fields each are on file, a third with entries, then a check of all jobs takes under 4 seconds and one of a single job under 1.5, also the eighth time in one session. The app's calls stop after 8.
- When the undo runs, then the earlier body, owner, settings and grants are back and every old line with them, and the migration applies again. It refuses after a later migration, or after a change to the body, mode, settings, owner or grants.
