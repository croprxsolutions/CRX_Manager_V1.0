## 2026-12-23 - A tab left open through an update no longer crashes

A deploy removes the previous version's files. A tab opened before it could then ask for a part of the app that was gone, and showed "This page crashed", for example right after saving a new job. Now:

- The part that could not load says "Reload to open this part", with a Reload button, and the "A new version of CRX is ready" notice appears. Nothing reloads by itself.
- On the job page, the field map and the map picker fail on their own, so the rest of the page and anything typed stay in place (`src/components/lazyPanel.tsx`).
- The notice's Reload button also works when no update is waiting in the background.
- The "Map & logs" shortcut on the job page still scrolls to the right place when the map could not load.

An error thrown by code that did load still shows the crash card. The customer page's field map is not covered yet (#4633).

Proof: two production builds served one after the other under an open tab, on the local test copy with invented data. Before: saving a job, opening the map picker with unsaved work, and opening another page all crashed. After: none did, and the unsaved work was kept and then saved. Safari and Firefox were checked by their error wording in unit tests only.
