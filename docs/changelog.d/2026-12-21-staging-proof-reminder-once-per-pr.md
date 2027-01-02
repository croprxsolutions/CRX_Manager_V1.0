## 2026-12-21 - Staging proof reminder holds a session only once per PR

Mason, 2026-12-21: the end-of-turn reminder in `.claude/hooks/staging-proof-reminder.mjs` now holds a session's turn once per merged PR, then stays quiet for that PR. Before, it held the end of every turn until the proof was posted. On 2026-12-21 it held the coordinator session 8 times while a different session was already doing the #4199 proof, and caught nothing.

What still happens: the note right after an agent merges into staging is unchanged, the first turn-end after the merge is still held with the full proof steps, and the release gate still refuses a release while any staging PR lacks its proof. Which PRs were already reminded is kept per session in `.claude/session-state/staging-proof-pending-<session>-reminded.json`.

Proof: a new test in `.claude/hooks/staging-proof-reminder.test.mjs` runs the hook twice at turn-end with a PR still due. It fails on the old hook (second turn-end also held) and passes on the new one (first held, second quiet).
