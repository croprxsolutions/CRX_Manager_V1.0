## 2026-12-27 - The automatic folder cleanup spares sessions left open overnight, and finishes what it starts

**What was wrong.** On 2026-12-24 an open Claude session's own folder under `.claude/worktrees/` was found half-deleted. The session-start cleanup hook (`.claude/hooks/worktree-cleanup.mjs`) fits both halves of that. It treated any finished folder with no activity for 3 hours as abandoned, and a session waiting overnight for its next message has none. It also stopped each removal after 6 seconds, which is too short for a folder with installed packages, so the folder was left partly deleted and no later cleanup finished it. No work was lost: only clean folders whose work is already in `main` or a merged PR qualify.

**What changed.** A finished folder must be idle for 24 hours, not 3, before the hook removes it (the same wait applies to empty left-over folders). Each removal now gets 10 minutes. The hook runs in the background, so no session waits for it. What counts as finished is unchanged.

**Proof.** A 63,006-file package folder took 17.5 s to remove; with the 6 s limit it was cut off and left behind in the state seen on 2026-12-24. `worktree-cleanup.test.mjs` now slows one removal past 6 s and adds a folder idle for 15 hours. It fails with either old value put back and passes with both new ones.
