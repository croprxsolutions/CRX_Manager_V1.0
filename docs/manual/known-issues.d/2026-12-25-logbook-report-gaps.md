## 2026-12-25 — Application logbook: export and picker gaps

**Severity:** MED. **Area:** Reports, Application Logbook. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found in review of #3807 (`src/components/reports/LogbookReport.tsx`). Items 1-4 are older than that change; item 5 came with it.

1. **FIXED 2027-01-02. FAA exports leave out the county or state.** On screen, the FAA Aerial logbook shows county and state together. Its CSV prints the county without the state (except when a record's fields are in different places, where the county list carries each state), and its PDF prints neither.
2. **FIXED 2027-01-02. Exports leave out the volume's unit.** The CSV and PDF print the volume number alone, so 50 gallons and 50 liters both read 50. The screen shows the unit.
3. **The pickers list active fields and applicators only.** Once a field or applicator is turned off, its past logbook cannot be chosen.
4. **A blend ticket's record has no aircraft.** Filing a ticket saves no vehicle (`create_application_record_from_blend_ticket`), and the FAA logbook lists only records with an aircraft, so an aerial ticket never shows there.
5. **A field with no county or state is not pointed out on the FAA logbook.** When one field of a record has a location and another has none on file, the row shows only the known one, as if both were there. So do the CSV and PDF. The legal descriptions in the files leave out a field with none in the same way. Filling in the field's county and state fixes the row.
