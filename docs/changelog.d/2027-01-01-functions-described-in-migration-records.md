## 2027-01-01 - New database functions are described in their migration's own record

- `ship.md` and the `create-migration` and `new-rpc` skills now say to describe a function in
  `docs/reference/migrations.d/<migration>.md` and to add nothing to the shared `rpc-functions.md`, where branches
  kept clashing (13 times in one night). The folder's README shows the format.
- `rpc-functions.md` keeps every line and gains a note at the top on where newer functions are and how to search.
- The `review-workflow` and `whole-codebase-audit` workflows, the map-drift audit prompt, the README, the production
  runbook and the product Stage 2 build sheet now point to both places.
- No hook, check, generator or app code changed. The workflow map still reads only `rpc-functions.md`, so it does not
  list a newer function that no screen calls.
- Decision: `docs/manual/decision-log.d/2027-01-01-functions-described-in-migration-records.md`.
