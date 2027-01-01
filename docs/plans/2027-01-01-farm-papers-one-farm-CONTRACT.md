# Two more papers leave the neighbor out

Mason, 2027-01-01. Asked whether the Chemical Application Report, and the Record Book file made for one customer, should also leave the neighbor's name off a shared spray, he answered "Yes". It follows the farmer's logbook (`2027-01-01-logbook-one-farm-CONTRACT.md`).

Screens only: no migration, no stored row, no permission. A field's farm is its owner now, as in the logbook.

## Chemical Application Report

Printed from the job page and from the jobs list.

1. **A job whose fields all belong to one farm** prints as before, with every billed customer on it, and nobody is asked anything.
2. **A job with fields of several farms** first asks which farm the report is for: one button for each farm, and "Whole job (names every farm)", which prints as before. Closing the question prints nothing and does not mark the job Printed.
3. **One farm's report** names only that farm as customer, with its account number. It holds the farm's fields, acres, crops and pests, and its part of each product. Rates, EPA numbers, re-entry and harvest days, the day and the applicator stay. One line says that the job also covers land of another farm, without naming it. The farm's name and account number (or its first field, without one) are in the file's name, and the activity list names the farm. Printing it marks the job Printed, as the whole report does.
4. **The part of a product** is by acres: one spray puts the same rate on every field. A field-work job files a record for each field instead, so there the farm's own filed passes are added up.
5. **A part that is not known shows a dash,** never the whole job's amount. That is so when nobody entered acres for one of the job's fields, or when the acres on the spray record are not those of the fields on the job now. A field that had planned acres and was filed at 0 was not sprayed: its farm gets 0 and the others get all of it.
6. **A farm this person may not read** has no button, and the question says to ask the office for its report. When the fields' owners cannot be read at all, nothing prints.

The applicator sheet, loader worksheet, summaries and every other paper do not change.

## Record Book file

1. With **one customer picked**, the CSV names only that customer. On a record shared with another farm it holds only that customer's fields and their acres; the acres are blank when one of those fields has none on file. The column reads "Acres (part, if shared)".
2. A job closed pass by pass files one record for each field. A planned field's record is filed under the job's customer, whoever owns the field. So a pass on a field the picked customer does not own always stays out of its file, and the message after the export says how many were left out. That also leaves out a field sprayed for somebody who does not own it: nothing on the record tells the two apart.
3. Any other record, of an ordinary job or a blend ticket, whose customer owns none of its fields is shown whole, under that customer's name: the fields were sold since, or were sprayed for a customer who does not own them. Of a shared record whose own field was sold, that is every field on it, as in the logbook.
4. The screen still names every farm, and so does the CSV of all customers. A line under the filters says what the file of one customer holds, and that file carries the customer's name.

## Known gaps

- A field sold since counts as the new owner's, because nothing filed says who owned it that day.
- Parts are rounded to four decimals, so the farms' parts can miss the job's total by 0.0001.
- On a job finished before sprayed acres were kept, the part goes by the planned acres, as the whole report does.
- The question can stay open while somebody corrects the job. The report then prints what was on file when it was asked for.
- In the Record Book file a field counts at its filed acres, also when nobody entered them: then that is 0, or the field's whole size. The logbook leaves those blank, because only there the plan is at hand.
- A job number, and the line in rule 3, still show that a job is shared.

## Proof

`reportFarms.test.ts`, `ApplicationRecords.test.tsx`, `chemicalApplicationReportPdf.test.ts`, and the print buttons in `JobDetail.officeJobs.test.tsx` and `Jobs.printedStamp.test.tsx`.
