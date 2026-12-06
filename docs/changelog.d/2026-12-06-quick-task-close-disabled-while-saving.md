## 2026-12-06 - Quick Task and Schedule callback: Close shows as disabled while saving

- Part of #2729 (deferred LOW "Close during a slow save", `docs/manual/known-issues.d/2026-11-29-manager-followups-2729-deferrals.md`).

### What changed
- The Quick Task / Schedule callback window's Close (X) button now shows as disabled while the task saves. It used to look pressable but did nothing, so a user on a slow connection could not tell why the window stayed open. Escape and a click outside the window are ignored while saving, as before.

### Proof
- New `src/components/team/QuickTaskModal.test.tsx`: Close is enabled, turns disabled during a save that has not finished, a press does nothing, and the window closes once the save lands. Fails on the old code (Close stayed enabled).
- Team, Sales follow-ups and Customer Detail tests pass (130); type check and lint are clean.

### Not verified
- Not checked in the browser. The other #2729 items (farm or quote label on the form and the MED cases) are still open.
