## 2026-12-31 - Job lines, recipes and load sheets: nine smaller gaps closed

The nine points left over from the last review of the job line pricing change (#4787). No migration.

- **Two owners on a tiny line:** the job line says when it is too small to split between the job's owners, because the invoice would refuse the whole job. It does not stop the save.
- **Too many decimals before the product is picked:** a total such as 1.00015 qt is cleared with a message when the new unit would round it. It used to be rounded without a word.
- **Same recipe name twice:** after a recipe save whose reply was lost, a changed version cannot take the same name while that page stays open, or for 10 minutes after the job is left and reopened in the same browser tab, as long as the request key itself is kept.
- **Master mix, totals off their rate:** a job whose saved total is over half a percent from its rate always loads on its own, also beside a job that is off by the same share.
- **Master mix, older totals:** a total saved with more than 4 decimals is split as it was saved, so the sheet no longer prints an amount the job's own worksheet refuses.
- **Loader preview:** a blank or unreadable total shows "No amount". It used to show 0.
- **Use Last Recipe:** has a Cancel Loading button while it loads.
- **Recipe dialogs:** say that a rate's own unit is not stored and is picked again on loading (also #4717 item 6).
- **Contract:** the delivery line names `Dev`.

Two more from Mason's Dev try-out the same day ("fix the job page totals and that recipe message"):

- **Job page totals after completion:** a job sprayed on other acres than planned shows each line's sprayed amount and the sprayed totals, and calls the old figures planned. Display only: the saved totals, stock and invoices are unchanged. If the sprayed acres cannot be read, or the job is a field-work job, the page says the figures are the plan.
- **Blank unit message:** says which unit is blank and what to pick. The save is still refused, as `save_job` refuses it.
