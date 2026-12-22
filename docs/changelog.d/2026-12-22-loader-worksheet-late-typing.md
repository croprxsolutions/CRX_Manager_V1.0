## 2026-12-22 - Loader worksheets no longer lose what is typed while they save (#3922)

- The worksheet editor and the load acres lock while a save runs and open again once the saved rows show. The list stays on screen meanwhile, one change runs at a time, and keyboard focus returns to the button used.
- Saving one worksheet keeps load acres typed but not yet saved, unless the selected worksheet's own layout changed.
- After a failed or lost reply the typed text stays and the page reads what was really saved. With no connection the plan, or the open editor, stays in view.
- A list read that arrives late, or after leaving the job, changes nothing and shows no message. A save that fails after leaving still says so.

Screen only. Not changed: retrying a new worksheet after a lost reply can still add a second one (#3929), and choosing a worksheet is still two saves (#3925).
