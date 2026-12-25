## 2026-12-24 - `pr-readiness` report runs much faster

- `npm run pr-readiness` prints the same report, much sooner. No gate or shared guard library changed.
- Cause: the Sol proof search ran `git ls-files` once per proof file on the computer, so a pull request on the Sol list could take minutes or hit the tool timeout. It now asks only when a proof lists an owner acceptance, only about the folders that could hold that acceptance, and once per folder.
- The independent GitHub reads are fetched side by side (at most six at a time), for all the pull requests asked about. Only a successful read is reused; a failed one is read again by the same code as before, so it still prints UNREADABLE or NOT READY.
- Proof: `node scripts/pr-readiness.test.mjs`, plus old and new output compared line for line on real pull requests.
