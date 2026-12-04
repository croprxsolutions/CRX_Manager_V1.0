## 2026-12-02 - pr-readiness says NOT READY when the main CI suite never ran

`npm run pr-readiness` now prints `main CI run on head: yes|NO` under the checks line. During the
2026-12-02 GitHub Actions outage, #2881's events were dropped: only Vercel's two checks showed, the
script read "2 total, 0 pending, 0 bad", and a READY went to the merge captain with CI never run.
The new line needs the `CI -- Lint, Type Check, Test, Build` summary job on the head, and on NO
suggests `gh pr close` + `gh pr reopen`, which retriggered CI with no code change. Still no overall
READY verdict; the merge gates decide.
