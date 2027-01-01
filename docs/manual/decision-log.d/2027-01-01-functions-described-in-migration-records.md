## 2027-01-01 — New database functions are described in their migration's own record

**Decision (Mason, 2027-01-01, chat):** "Build both", answering a report whose second item was "Describe new database functions in each migration's own record, not the shared list".
**Why:** every migration with a function also added a line to the one shared file `docs/reference/rpc-functions.md`, so two branches that each added a line clashed there: 13 times in one night. Each migration already has its own record file, which no other branch writes.
**What this forbids/implies:**

- Describe each new, changed or dropped function in `docs/reference/migrations.d/<migration>.md`, under **Functions**, after the first paragraph. The format is in that folder's README.
- Add nothing to `rpc-functions.md`. Its existing lines stay where they are. To find a function, search both places; the newest record wins.
- Instructions only: no hook, check or generator changed. The workflow map still reads only `rpc-functions.md`, so it does not list a newer function that no screen calls. This line is the builder's note, not Mason's words.
