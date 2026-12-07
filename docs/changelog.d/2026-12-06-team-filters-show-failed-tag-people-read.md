## 2026-12-06 - Team Board: Filters say when tags or team members could not load

- Part of #2715 (quick win "surface loading or error states", `docs/audits/2026-11-26-team-board-followups.md`).

### What changed
- The Filters panel used to say "No tags available" when the tag read failed, and showed only "Unassigned" when the team member read failed, so a failed load looked like an empty list.
- Each read now shows "Tags could not be loaded." or "Team members could not be loaded." with Try again.

### Proof
- Two new tests in `src/components/team/TeamBoardFilters.loadFailed.test.tsx` (failed tag read then Try again, thrown team member read); both fail on the old code.
- Team tests pass (74); type check and lint are clean.

### Not verified
- Not checked in the browser.
