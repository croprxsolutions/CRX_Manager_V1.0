## 2026-12-22 - Loader worksheets no longer lose what is typed while they save (#3922)

- The worksheet editor and the load acres lock while a save runs and open again once the saved rows show. The list stays on screen meanwhile, one change runs at a time, and keyboard focus returns to the button used.
- Saving one worksheet keeps load acres typed but not yet saved, unless the selected worksheet's own layout changed. "Load acres not saved yet" shows beside them.
- After a failed or lost reply the typed text stays and the page reads what was really saved. If that read fails too, the plan and any open editor stay in view with a notice that they may be out of date and a Check again button. Choosing a worksheet to print still shows the "could not be loaded" card, as before.
- Related changes made with it: a failed delete closes its question, and a failed Mark done asks the person to check the load instead of saying it was restored. Marking a load done never locks the load acres or takes the keyboard from someone typing.
- A list read that arrives late, or after leaving the job, changes nothing and shows no message. A save that fails after leaving still says so.

Screen only. Not changed: a save the server never answers keeps the editor locked until the browser gives up or the page reloads, retrying a new worksheet after a lost reply can still add a second one (#3929), and choosing a worksheet is still two saves (#3925).
