## 2026-12-22 - Ground Crews keeps drafts and never adds a member twice after a lost reply (#3859)

Text typed in the new crew or crew name box while a create or rename is saving now stays; what was
saved clears. Pressing Enter during a create no longer sends it twice, and each crew stays busy until
its own rename finishes. The jobs list behind now refreshes without the full-page loader, which used to
rebuild the Ground Crews window after every save and erase whatever was typed in it.

If the reply to adding a member is lost, the screen says it could not confirm the add and reloads the
members. Trying again reuses the first try's row id, so the database refuses a second copy and the
screen says the member was already added. Someone else with the same name can still be added on purpose.

A failed add names the member and crew, even after switching crews. After someone signs out, the next
person in the same tab sees no messages from the previous person's crew changes. No migration.
