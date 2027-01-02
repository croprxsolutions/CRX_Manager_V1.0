# Workflow corrections, December 15

Based on staging 49ec241bb3. Only screen validation, display and export scope change.
Existing role checks, prices, stock, stored records, reversals and retry keys stay as they are.
No migration, new storage or data cleanup. Revert the screen changes to roll back.
The separate search change belongs to #4039.

## Behavior and proof

Use invented records on the local test app. Reproduce each failure first.

- **Booking draw (#4022).** In QuoteBuilder and BookingDrawLines, reject negative, invalid and over-precision input before omitting intentional blanks and zeros. Keep the draft and mark the offending product. Preserve the existing extra-price choice and resume the original request unchanged after an uncertain response. As an authorized rep enter 2, blank, zero and -3. No order may be requested. Correct to 3, submit once and reopen the order and booking to check both products and remaining balances. The server still checks actor, quote version, lines, prices and replay in draw_down_quote (migration 20270225100000).
- **Completion (#4021).** In FieldView, count Unicode code points before confirmation or submission, including the online path that can fall back to offline. Never truncate. As an assigned applicator paste 4,001 characters offline, see one excess and retain the note with no queue entry. Correct to 4,000, save once, reconnect and reopen one completed job and its application record. Existing completion key, pending state and job snapshot handle repeated taps and stale work. The offline receipt limit is in stage_offline_action (20270428150000, lines 1104–1108).
- **Returns (#4025).** In returnCreditPreview show the first available billed rate from posted invoice cents and units, separately stating units taken first without credit. Keep the draft, unavailable, split invoice and role-specific cases and the credit calculation. With six gallons billed at $46.80 and four unbilled, verify the picker and previews at 4, 5 and 10 gallons give $0, $46.80 and $280.80 respectively. No return is issued. The existing get_return_line_sources supplies the unbilled quantity (20270409120000).
- **Report scope (#4018, #3838, #4023).** In SalesReports use the same rows for search results, totals and both downloads. Never sum per-group order counts when a search hides groups. Show when a distinct count is unavailable. Clear the rep filter on entering Customer View and keep internal fields hidden. Require a selected customer for customer-facing exports. Do not export while typed customer text is unresolved. Explicit additional selections or the linked-farm checkbox expand scope. Show actual names and scope before download and label combined PDFs accordingly. Clear linked choices on selection changes. Keep stale loads, failures and incomplete reads ineligible. Existing grants and payer filters remain in 20270201100000, 20261229150000 and 20270423150000.
- In Sales Detail and grouped views compare screen, PDF and CSV with two reps and single, multiple, linked, empty and unmatched selections. Include rapid selection changes, stale responses, failed reads and both admin and sales rep visibility. Check no other payer appears and compare rows and exact revenue. Never send a document.
- **Dates (#4024, #4031).** SalesReports and ApplicationRecords include today and the preceding 29 or 89 Chicago calendar dates using dateUtils. Test both clock changes and Dec 15 with rows on either side of the boundary. Start dates on Dec 15 are Nov 16 and Sep 17.
- **Narrow screens (#4036–38).** Check those two pages and DispatchBoard with a long customer name at 360, 390 and 430 pixels plus desktop. All controls and the job number must fit. Open the options menu, change filters and check results.

## Settled after local review, December 15

Mason accepted the narrow scope and the following choices on December 15.

- Entering Customer View without a farm hides results, totals and downloads and prompts staff to select a customer. Staff view keeps its all-farm report. Ignore the staff rep filter in Customer View and explain that all reps are included. Restore the staff filter on exit unless cleared. Reset table search and sort when changing tabs or views. When a selection is unresolved do not download. For an explicitly expanded group label the selected farm and linked count. For several selected farms label the combined count. The chosen names stay visible in chips. Use the existing table search and sort helper for every loaded page together. A narrowed grouped report does not claim a distinct order count.
- Keep Chicago-inclusive 30 days on Record Book and 30 and 90 on Sales Reports. No new presets or changes to other pages.
- Use decimal keypad text input for booking draws so invalid text, including abc, 1,5, 1e2 and -3, cannot disappear as blank. Retain the two-place warning and existing versioned retries. No allocation changes for #3503 or #3546. The server cannot catch omitted lines. Older clients need a refresh.
- Enforce the note limit even when connected because a lost connection can queue the same request. Weather and numeric field rules are outside #4021.
- The admin checks 4, 5 and 10 gallons. The rep keeps the existing server allowance and preview. Use the first eligible billed part after unlinked credits. No changes to submit or permissions.
- Keep monetary figures together on phones. Verify actual widths and controls. Keep Luna, Sol, final review, Taha holds and staging gates per ship.md.
