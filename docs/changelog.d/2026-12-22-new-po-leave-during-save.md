## 2026-12-22 - New Purchase Order tells the truth when staff leave during a save (#3900)

- Leaving after a save or submission was sent no longer says the changes will be lost. The warning says leaving will not cancel it, and to look in Purchase Orders before entering the order again.
- If the save finishes while the warning is open, nobody is moved. The warning says how it ended (saved, refused or not known) and lets staff choose.
- If the save finishes in the split second between the click and the warning appearing, the page opens the saved order without asking, as it did before. Nothing is lost.
- A submission that is still pending or unconfirmed now warns too.
- The notice shown after opening another reorder no longer says changes were refused when none were made, and "Check order status" can be opened separately with Ctrl, Cmd or Shift.
- What is saved, the retry key and the totals are unchanged. No migration.
