## 2026-12-22 — Test-only changes get one Terra review, not Luna and Sol

**Decision (Mason, 2026-12-22, in session):** "Yes, do it", to letting test-only changes get the lighter review. The review tool now treats a test file as the merge gate has since 2026-11-07: a money word in a test's name does not make it money code.
**Why:** `luna-review.mjs --terra` refused such a test and asked for Luna, then Sol, while the merge gate needed no Sol. A small repair to one unreliable test (#4435) got both reviews for nothing. About 17 of 950 staging commits since 2026-11-23 were in this gap.
**What this forbids/implies:** the merge gate and the Sol list are unchanged. A change that also touches the money code itself, a test under a listed path (database, logins, receiving and the rest of `docs/reference/sol-required-paths.md`), any `.sql` file and Taha's lanes are still refused by `--terra`. This replaces the "tests too" part added in Taha's review of #2405.
