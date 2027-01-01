# One job on several fields: each field's logbook and dashboard (#3807)

Read at `origin/Dev` `6841202170`. Business rule (Mason's request, 2026-12-25): each field sprayed shows the application with that field's own acres.

## Outcome

When one job or blend ticket covers several fields, its filing is still one record. The By Field logbook and the Field Dashboard show that record under each of its fields, with that field's own acres. The By Customer, By Applicator and FAA logbooks still list it once with its total acres and now name every field (By Customer: only the chosen farm's own part since `20270507110000`). Read-only: no stored value, permission, table, function name, input or returned column changes.

Files: one migration that re-creates five existing functions, its reverse, its proof, and a column heading in `src/components/reports/LogbookReport.tsx`.

## Facts

- `application_records.field_id` holds only the first field (marked deprecated in 20260430150000). `application_record_fields` holds each field's acres, one row per field (unique on record and field), acres never null or negative.
- Newest bodies of all five functions: `20270502010000`. No later migration on `Dev`, on `staging` or in an open pull request replaces them.
- Writers: job completion writes one row per job field; a blend ticket writes one row per ticket field; field-app closing writes one record per pass and field, with exactly one row. A correction updates the same row.
- Job completion stores 0 acres for a field entered as not sprayed. It also stores 0 when nobody gave any acres: the job page saves a blank field acreage as 0, and its Complete button sends no sprayed acres. A blend ticket field with no acres can be 0 too. Nothing on the record tells these apart, and the job's plan can be edited after completion.
- A blend ticket files a field's whole size when neither actual nor planned acres were entered for it (`create_application_record_from_blend_ticket` and its at-completion body). The ticket's fields are locked while its record exists (`enforce_blend_ticket_fields_downstream_lock`), so the ticket still shows which fields had no acres entered.
- A one-field blend ticket can hold a ticket total that differs from its field row, which falls back to the whole field's size.
- The four logbooks run as the caller; row security lets admins and sales reps read every field row. `_require_page_access('reports')` and `require_admin_or_sales_rep()` are the gates and stay as they are.
- `application_records` and `application_record_fields` have no direct writes from signed-in users.
- Production held 0 application records on 2026-12-25 (read-only count), so no filed record changes how it reads on release day.
- No screen or export uses `field_legal_description`.

## Rules

1. **Which fields.** A record with field rows appears under each field in those rows, once per field. A record with no field rows appears under `field_id`, as today.
2. **0 acres.** A field recorded with 0 acres stays on the record: its logbook and dashboard show the record with 0 acres, and the other logbooks name it "(0 acres)" beside the other fields ("(0 ac)" since the second part below). The 0 can mean "not sprayed" or "left blank", and the app does not guess: a hidden treatment is the worse mistake, and 0 is what was filed.
3. **Acres.** The number of field rows stored with the record decides. Two or more: a field shows its own row's acres, as filed, even when they do not add up to the record's total. The exception is a blend ticket field nobody entered acres for: its whole size was filed, which nobody recorded as sprayed, so the field shows its acres blank and adds none to the season figure. One, or none: it shows the record's total, as today (the row's acres only when the total is blank).
4. **Dashboard season figures.** Applications, acres and distinct products count exactly the records listed, with the acres listed (blank acres add nothing).
5. **Volume and product amounts** stay as filed, for the whole record. The record keeps no volume per field, and working one out would print a figure nobody recorded. So nobody reads them against one field's acres, the By Field tab heads Volume "(whole record)", and its CSV and PDF, which also print product amounts, head both columns that way. The Field Dashboard shows neither figure.
6. **Other logbooks.** One row per record, total acres unchanged. Field names in the job's field order, separated by commas; two fields with one name are both listed. Legal descriptions as "field: description", leaving out fields with none. On the FAA logbook, fields all in one county and state show the two values as before; otherwise the county column lists each place once as "county state", with whichever of the two is on file, and the state column is blank. The county list covers every field on the record, 0-acre fields too; the names beside it say which had 0 acres. A one-field record reads as today, except that the FAA county and state lose any spaces typed around them. A record with no field at all still lists, with a blank field.
7. **Marks.** `being_corrected`, reversed records (the reversal deletes them) and invoice numbers behave as today (invoice numbers: until the second part below).

## Second part: every farm, its acres and its invoices (`20270506100000`)

Found by the field click-through of 2026-12-30: a record on the fields of two farms was missing from the second farm's logbook. Built on the rules above; rules 1 to 5 and the Field Dashboard do not change, apart from that wording.

**Since `20270507110000` the By Customer logbook no longer names every farm** (Mason, 2027-01-01). It still finds the same records, but on a shared one it shows only the chosen farm's name, fields, acres, invoices and part of the amounts: `2027-01-01-logbook-one-farm-CONTRACT.md`. What follows about customer, field names, acres and invoices stands for the other three.

- **By Customer** also finds the records that list a field the customer owns, fields recorded with 0 acres too. One row for each record, with the record's total acres.
- **Customer**, in all four: the record's own, then every other farm that owns one of its fields, in the record's field order. The owner is the field's owner now, as in Field Setup, so a one-field record whose field another farm owns names both.
- **Field names** where one row stands for the whole record (By Customer, By Applicator, FAA): each field of several has its acres beside it, `North (40 ac), South (0 ac)`. This replaces "(0 acres)" in rules 2 and 6. A ticket field nobody entered acres for (rule 3) is named without acres. A record on one field reads as before.
- **Invoice**, in all four answers (the FAA tab and the exports have no invoice column): every invoice of the same bill (`invoice_group_id`) that is not deleted, voided or cancelled, in number order. One invoice reads as before. When none is left that the person may open, the one the record points at, as before. A person sees only the numbers of invoices they may open, and the bill is found through the invoice the record points at: a sales rep who may not open that one sees no number, as before. A blend ticket's record points at no invoice, so its number stays blank, as before.
- **Amounts** on the screen and in the exports to at most four decimals: some records hold 7.974999999999999. A PDF row that fits on a page stays on one page.
- **Record Book and Lot Trace** (screens only) go by the same rule: every field of the record, every farm that owns one, and "(0 ac)" beside a field filed at 0 acres; Lot Trace puts it beside the farm. A reader who may not read a farm's name sees "another farm". Lot Trace says in red when an owner could not be read.
- A record with no field rows keeps its one field and farm, as before. Its invoice follows the rule above.

A first build worked this out in a shared function called for each record. On 5,000 records that took 4 to 8 seconds against 0.4 before, so each logbook now holds its own lookup, as in the first part.

An earlier version of this part left out a field recorded with 0 acres and its farm when another field had more. Rule 2 stands instead: in a spray record a hidden treatment is the worse mistake, and the 0 is printed beside the name.

Undo: `scripts/smoke/logbooks-name-every-farm-reverse.sql`, before the reverse of the first part. It refuses, and changes nothing, when a mode, setting or grant was changed since. Proof: `scripts/smoke/prove-logbooks-name-every-farm-real-schema.mjs`.

## Delivery

Database and heading ship together; signatures and columns do not change, so an open older tab keeps working. Until it reloads it lacks the clearer heading, and prints a comma after an FAA county list. The migration refuses unless all five functions are exactly the reviewed ones, and the reverse refuses unless they are exactly this migration's. Before a production apply, count multi-field records again. Reverse: `scripts/smoke/logbook-multi-field-reverse.sql` puts the five earlier bodies back.

## Proof cases

Run by `scripts/smoke/prove-logbook-multi-field-real-schema.mjs` on a disposable database built from the production baseline and every earlier migration, calling as the real roles.

- When a job on three fields is completed with 40, 25.5 and 10 acres, then before the change only the first field shows it, with 75.5 acres; after it, each field shows it once with 40, 25.5 and 10, in the logbook and on the dashboard with matching season figures.
- When the first field of a job was entered as 0 acres, then it shows the record with 0 acres, not the whole job's, the other fields show their own, and the other logbooks name it "(0 acres)".
- When a job field was saved with blank acres and the job was completed from the job page, or a blend ticket field holds 0 acres, then the field still shows it, with 0 acres.
- When an 80-acre ticket has 80 acres entered for one field and none for a second, 100-acre field, then the first shows 80, the second shows the record with blank acres, and the ticket's field list refuses a change.
- When a record has one field row, or none, then every one of the five answers is identical before and after.
- When the other three logbooks list the three-field record, then it is one row, 75.5 acres, with all three names.
- When a record is being corrected, then every field's row carries the mark.
- When a correction moves a record from one field to another, then only the new field shows it; when an admin reverses the record, then no field shows it.
- When the caller is an admin or a sales rep, then they read it; a driver, an applicator and a signed-out caller are refused with the same message as before. A sales rep with Reports hidden is refused the logbooks and keeps the dashboard, as before.
- When the reverse file runs, then the five functions, settings and grants equal the originals, and it refuses when putting the bodies back would change a setting; a grant changed since is kept as it is; when the migration runs twice or over a changed body, it refuses and changes nothing.
- When the By Field tab is open, then its headings read "Volume (whole record)" and "Products (whole record)" (the second in exports only); other tabs are unchanged.

## Open business decisions

None block this change. Two questions for Mason afterwards:

1. Should the By Field logbook also work out each field's share of the gallons and product amounts? Recommended for now: no, show what was filed.
2. When a blend ticket on several fields has a field with no acres entered, its record files that field's whole size. These reports show it blank; the record itself still holds it. Should the ticket ask for acres per field first? Recommended: yes, as its own change (`docs/manual/known-issues.d/2026-12-25-ticket-record-full-field-acres.md`).

## Challenge

Astra (`gpt-6.3-astra`, high), 2026-12-25, on this contract before any code: 65 items (17 defects, 17 decisions, 28 missing evidence, 3 suggestions by its own labels, approximate). Settled as follows.

- **Corrected above:** which rule wins for a one-field record holding 0 acres; the dashboard does not follow the Reports switch; counties in two states; ties in field order; exact-version checks on the migration and its reverse; correction and reversal proof cases.
- **Field rows that do not add up to the record's total:** the row is what was filed as that field's acres, which is the rule asked for. At first this also covered a ticket field's substituted full size; Sol's first round showed that would report acres nobody entered, so rule 3 now leaves those blank. The filing itself is unchanged and tracked in `docs/manual/known-issues.d/2026-12-25-ticket-record-full-field-acres.md`.
- **Ground work, tickets with no applicator, name-based product counts, historical field names, date order, sizes and rounding on screen:** existing filters and behavior, unchanged.
- **Access:** `20270420150100` and `20270429140000` removed every direct write to both record tables; the owner-run dashboard already returns the full filing to the same office roles.
- **Late replies and exports:** `LogbookReport.tsx` drops an older reply and reads again before each export; `LogbookReport.test.tsx` covers it.
- **Smaller design (two functions only):** declined, because naming every field in the other logbooks was asked for and fits the existing columns.
- No second challenge: the corrections narrow or clarify the rules above.
- **After the build**, the two database reviewers found that rule 2, as first written on `sprayed_revision`, would have hidden a field sprayed with blank planned acres. A second version that read the job's planned acres could be changed by a later edit of the job. Rule 2 now hides nothing.
