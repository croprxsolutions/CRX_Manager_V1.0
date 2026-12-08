## 2026-12-05 - Field Stop uses the shared pinned main button (#2657)

- `src/pages/FieldStop.tsx` had its own copy of the 56px green bottom button (`MainAction`). Its five main buttons (Start Delivery, Items -> Sign, Sign -> Review, Complete, Next Stop) now use the shared `src/components/ui/PinnedAction.tsx`, and the local copy is deleted. Same size, colour, pinning above the phone's bottom bar, disabled state and desktop-width layout (the same `md:` classes are passed in). No change to what any button does.
- Closes #2657.
- Proof: FieldStop driver/billing, FieldRoute and page smoke tests pass (76 run); a new test checks the Start Delivery button sits in the shared pinned wrapper with its desktop classes and fails on the old code. `tsc` and eslint clean. Not walked through on a phone.
