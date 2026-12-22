## 2026-12-21 - Rebate program form: no duplicate on retry, no late-reply surprises, no silent rounding

On the Rebates screen:

- Create Program keeps one stable id for the life of each Add form. If the first save went through but its reply was lost, pressing Create Program again recognises the saved program (only after reading it back and finding it identical) instead of creating a second one. No database change.
- Cancelling a pending program or claim save and opening another form no longer lets the first save's reply close the newer form or discard its draft. The list still refreshes.
- A Rebate Amount with a fraction of a cent (such as $0.015) is refused with the standard "no more than two decimal places" message instead of being saved as $0.02. The database column holds whole cents.
- Rebate %, Min Volume and Max Volume now also refuse more than two decimals (or a negative or oversized number) instead of rounding silently, so a retried save can be compared exactly with what is stored.
- Double-clicking a claim status button (for example Mark Paid) runs the change once and writes one Activity entry.

Known-issues entry `2026-12-10-rebates-program-form-saves` is fixed and removed. The claim-save lost-reply redesign (`2026-12-03-rebates-claim-retry`) is untouched and stays parked.
