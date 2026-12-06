## 2026-12-06 - Team Board: a task's Activity tab shows Try again when its read fails

- Part of #2715 (quick win "surface loading or error states for note activity", `docs/audits/2026-11-26-team-board-followups.md`).

### What changed
- A task's Activity tab used to say "No activity yet" when its read failed, and stayed on the loading skeleton for good when the read threw. It now shows "Activity could not be loaded" with Try again.
- A reply for a task that is no longer open (or an older refresh) no longer lands on the open task's feed.

### Proof
- Two new tests in `src/components/team/ActivityFeed.test.tsx` (error result, thrown read); both fail on the old code.
- Team component and Team Board tests pass (109); type check and lint are clean.

### Not verified
- Not checked in the browser.
