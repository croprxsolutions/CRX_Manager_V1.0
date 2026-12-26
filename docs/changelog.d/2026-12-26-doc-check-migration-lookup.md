## 2026-12-26 - The docs check looks up migrations faster

`npm run check:docs` searched the whole migration history (about 2 MB) once for each of the 1,432 migration files. It now collects the numbers in that history once and looks each migration up there first (`unindexedMigrations` in `scripts/check-doc-drift-lib.mjs`). Only a version found as a whole number skips the search. A version inside a longer number, an older migration recorded by name only, and a file with no version still get the same full search, so nothing passes that failed before.

Proof, on one Windows PC:

- That lookup went from about 365-545 ms to about 3-7 ms. The whole check went from a median of 2.05 s to 1.35 s over 8 alternating runs each; single runs varied from 1.2 s to 2.8 s, so expect a saving of roughly half a second.
- The full output is byte-for-byte the same before and after. With two unrecorded migration files added to a scratch copy, both versions failed with the same output and named both files.
- Old and new logic agreed on 20,009 made-up and altered histories, which included 6,622 missing files.
- `scripts/check-doc-drift.test.mjs` has new cases for each path and passes.

Not verified: timing in CI.
