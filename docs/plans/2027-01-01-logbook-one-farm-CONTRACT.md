# A farmer's logbook leaves the neighbor out

Mason, 2027-01-01, through the merge captain. Asked "When two farms share a spray, leave the other farm out of a farmer's logbook export?", he answered "1 yes".

One migration, `20270507110000_logbook_one_farm`, with its own undo. It re-creates one read, `get_logbook_by_customer`, which the By Customer tab of the Application Logbooks shows and both its files print. The tab gets a note. No stored row, permission or other logbook changes. It replaces what `2026-12-25-logbook-multi-field-CONTRACT.md` ("Second part") says about By Customer.

## Rules

The chosen farm is the one picked on the tab. A record is **shared** when that farm owns some of its fields and another farm owns others. The owner is the field's owner now, as in Field Setup and the other logbooks.

1. **Which records.** The same ones as before, in the same order, once each. No record drops out.
2. **Customer.** The chosen farm, never another one.
3. **Fields of a shared record.** Only the farm's own, with their legal descriptions. Two or more each have their acres beside the name, as before. One field stands alone, because the Acres column then says it.
4. **Acres of a shared record.** The filed acres of those fields, added up. Blank when nobody entered acres for one of them. Beside others, such a field is named without acres. Nobody entered acres means:
   - on a blend ticket: neither planned nor sprayed acres, whatever was filed for it (its whole size, or 0 when that is not on file);
   - on a job: 0 filed for a field without planned acres, or with 0 planned. The office's form carries a blank plan forward as 0. A 0 filed for a field that had planned acres is a real 0: not sprayed.
5. **Gallons and product amounts of a shared record.** The farm's part by acres: its acres over the acres filed for all the record's fields. One spray puts the same rate on every field, so the farms' parts add up to the filed amounts. Names, EPA numbers, rates, units and the restricted-use mark stay as filed.
6. **A part that is not known is left out**, and the whole record's amount is never shown in its place. That is so when:
   - nobody entered acres (rule 4) for a field of the record, the farm's or the neighbor's: then no farm's part is known;
   - the fields' acres do not add up to the record's total (0.01 acre for each field is allowed for rounding; a record without a total goes by its fields);
   - the farm's own acres are 0. The record stays listed with 0 acres.

   The screen shows a dash for the gallons, the files a blank, and "(amount not known)" stands beside the product's name. Those words stand in the files of every logbook, wherever a product has no amount. An amount filed as text or not at all is not known either. A product list that is not a list cannot be split, so a shared record then shows no products.
7. **Invoice of a shared record.** Only invoices made out to this farm, by the earlier rules (same bill, still counting, and which numbers the reader may open). None of its own, no number. A cancelled, voided or deleted invoice of this farm that the record points at shows only while no invoice of that bill counts, as it did before. A record that is not shared keeps its numbers as before, whoever pays: a number names nobody, and it is only on the office's screen, not in the files.
8. **Fields sold since.** Nothing filed says who owned a field on the day. A job keeps its fields without an owner. A blend ticket keeps a farm beside each field, but the screen fills it in, also from the ticket's own customer, and nothing checks it.
   - A record whose customer is the farm, which owns none of its fields now: it stays, with every field, the whole record's acres and amounts and its invoice numbers as before. Only the customer follows rule 2.
   - A farm that sold one of several fields: the sold field counts as the neighbor's, so the farm's list leaves it out and the new owner's list has it.
9. **A record of one farm**, or one from before the field list, reads exactly as before, apart from the other farm's name.
10. **The tab says so.** Under the table, and at the end of the PDF: "On a spray shared with another farm, acres and amounts are this farm's part, by acres, where known. A spray on fields this farm no longer owns is shown whole." Both files head three columns "Acres (part, if shared)", "Volume (part, if shared)" and "Products (part, if shared)". By Customer only.

By Field, By Applicator, FAA, the Record Book, Lot Trace, the Field Dashboard and the filed record do not change.

## Delivery

Database first, then the screen: over the earlier body the new note and headings would not be true. An open older tab keeps working. It prints an amount that is not known as "( gal)" until it reloads.

After `20270506100000`. Undo: `scripts/smoke/logbook-one-farm-reverse.sql`, after the earlier screen is back.

## Known gaps

- **A field sold since:** the spray moves from the old owner's list to the new owner's, even when it was done before the sale, because the record does not keep who owned the field that day.
- **The neighbor's field had planned acres and 0 was filed:** this farm gets all the gallons and product, because the record itself says all of it went on the other acres. That is too much if the 0 was a mistake.
- **Acres nobody entered on a job, for a field whose size is on file:** when the plan is empty and no acres are sent, the field's whole size is filed, and nothing on the record tells it from acres somebody entered. It is split as if entered.
- **The plan changed after the record was filed:** the record does not keep the plan of each field, so this reads the job's plan of now. The job screen closes its fields once the job is completed and refuses a save from before that. The database itself refuses a change only once the job is invoiced (a job with its stock in the cab: once it is completed), so an old version of the app could still save one. Planned acres entered then turn a blank into a real 0, and planned acres taken out turn a real 0 into a blank. A blend ticket's acres are locked once its spray record is filed.
- **Somebody who types 0 on a field without planned acres** because it was not sprayed: it reads as a blank, and no part is shown.
- **The files round each part to four decimals,** so the farms' parts can miss the filed total by 0.0001.
- **A sales rep who may not open the neighbor's invoice** cannot be told that it still counts, so their screen can show this farm's own cancelled number beside the record.
- **The new owner of a sold field** sees, on the office's screen, the invoice numbers of the seller's bill for a spray only on that field: for the new owner the record is not shared (rule 7). The files print no invoice numbers.
- A record whose customer owns none of its fields now still names those fields, without the farm that owns them.
- A record number, and the sentence in rule 10, still show that a spray can be shared.
- Crews that close a job pass by pass file one record for each field. Those amounts are already exact for each field and are never split here. No other record keeps amounts by field.
- The Record Book's file for one customer and the Chemical Application Report leave the other farm out since the same day: `2027-01-01-farm-papers-one-farm-CONTRACT.md`. Other papers that can go to one farmer, such as an invoice's "Grower shares", still name the other one.

## Proof

`node scripts/smoke/prove-logbook-one-farm-real-schema.mjs` (Docker, network off), on invented records of four farms, as the real roles:

- shared by two and by three farms, a farm with one and with two of the fields, a ticket with every field's acres, acres rounded one by one: each row holds only the farm's own, and the parts add up to what was filed;
- a field filed at 0, all at 0, a ticket field nobody entered acres for (the neighbor's, and the farm's own, filed at its whole size or at 0), and acres that do not add up, by a lot or by 0.03 on two fields: the part is not known;
- a job's field filed at 0, without planned acres (both farms' parts not known, the neighbor's blank and the farm's own) and with 40 planned (the other farm keeps the filed amounts), on invented records and on two jobs completed through `complete_job`;
- on the shared record: this farm's invoice cancelled or deleted, with and without another that counts;
- a shared record without gallons, with an empty, a text and a 0 amount, with an empty product list, and with one that is not a list;
- a sold field, all fields sold, a record without a field list, an inactive field and an inactive customer;
- the same rows in the same order as before, newest first, and no deleted invoice of the bill;
- rows of one farm compared as text before and after, also when two payers share the bill and when somebody else pays all of it; the other logbooks and the Field Dashboard too;
- no row shows another farm's name, and no shared one its fields or invoices, also when the neighbor alone is billed;
- an admin and a rep may read it; a driver, an applicator, a rep with Reports hidden and a caller who is not signed in are refused;
- the time on 5,000 shared records beside the earlier body; what the apply and the undo refuse; the undo, and applying again.

The screen and both files: `LogbookReport.test.tsx`.
