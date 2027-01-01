## 2027-01-01 - A passed local browser test is no longer thrown away over a plugin's cache file

The Impeccable design plugin saves its own cache file while a session works. The local browser-test tool saw that as a change to the checkout and refused to record a test that had passed, about 35 times since 2026-12-07.

- `.gitignore` now names `.impeccable/hook.cache.json` and its temporary files.
- When Windows loses file events, the tool compares the whole checkout again. That check now skips only the `.impeccable` folder's own modified time. An edit to the shared files in that folder, or to any other file, still voids the test. The one thing it no longer sees, and only in that case, is a file added to that folder and removed again during the same test.

Development tool only: no app, database or guard change.
