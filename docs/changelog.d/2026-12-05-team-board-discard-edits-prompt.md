## 2026-12-05 - Team Board form asks before throwing away typed edits

- Team Board's add/edit form now asks "Discard your edits?" (or "Discard this draft?" for a new note) when it is closed with typed changes by Cancel, Escape, the X or a click outside. "Keep editing" keeps the text; "Discard" closes the form. An unchanged form still closes straight away. Saving is unchanged.
- This matters most after a save finds the task was deleted by someone else: the form keeps the typed text, and a stray Escape no longer loses it.
- Fixes and deletes known issue `2026-12-04-team-board-form-close-no-prompt` (#3048 review note).
- Proof: `npx vitest run src/pages/TeamBoard.test.tsx` 33/33 pass; the 4 new close-the-form tests fail on the old code. Not clicked through in a browser.
- Also (#3086 item 2, second half): the form's "Link to Entity" box is now tied to its label, so screen readers name it, and the Team Board tests find it by that name instead of "the last drop-down". #3086's other items (retiring a parked branch, an IPv4-only port check in a local proof script) are left for their owners.
