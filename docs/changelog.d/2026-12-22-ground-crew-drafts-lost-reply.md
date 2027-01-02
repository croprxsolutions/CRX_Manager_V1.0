## 2026-12-22 - Ground Crews keeps drafts and does not add a member twice when a lost reply is retried (#3859)

Text typed in the new crew or crew name box while a create or rename is saving now stays; what was
saved clears. Pressing Enter during a create no longer sends it twice, and each crew stays busy until
its own rename finishes. The jobs list behind now refreshes without the full-page loader, which used to
rebuild the Ground Crews window after every save and erase whatever was typed in it.

If the reply to adding a member is lost, the screen says it could not confirm the add and reloads the
members. Until a list or a reply shows whether the first try was saved, trying again on the same page reuses its row
id, so the database refuses a second copy and the screen says the member was already added. Once the
list shows the first one, the same name can be added as a second person. A refused retry gives the reason.
If the members cannot be reloaded either, the window says the list may be out of date and to reopen Members first.

A failed add names the member and crew, even after switching crews. After someone signs out, the next
person in the same tab sees no messages from the previous person's crew saves, and those saves start no
jobs reload. If a new search is run before a crew save finishes, the reload uses the new filters. An older
crew list load can no longer replace a newer one that loaded. No migration.

Not covered: the protection lasts only while the Jobs page keeps its state; reloading the page or running
a search forgets it. After a rename, the old name can show until the crew list reloads. The Tags and
Batches windows still reload the jobs with the full-page loader and may lose drafts the same way (not tested).
