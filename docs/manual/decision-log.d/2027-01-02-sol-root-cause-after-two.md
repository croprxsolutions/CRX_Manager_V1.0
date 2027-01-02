## 2027-01-02 — After two Sol rounds that did not end clean, find the root cause; the fourth needs Mason

**Decision (Mason, 2027-01-02, in chat: "Build it").** That was his answer to a proposal Claude and Astra wrote separately and then merged. It replaces the numbers in `2026-12-09-luna-two-rounds-then-sol.md` and `2027-01-01-clean-sol-rounds-do-not-count.md`; that a clean round does not count stays.
**Why:** from 2026-12-03 to 2027-01-02, 45 of 311 merged pull requests (14%) used 45% of all Sol gate runs, and the worst took 33. Sol passed first time in 89% of the changes with one Luna round, 69% with none and 74% with two (only runs whose result could be recovered, and a pattern, not proof).
**What this forbids/implies:**

- **Luna:** one round on a Sol-list change. A second only when the fixes changed how the business works or reached several parts of the app. The tool still stops a third.
- **Sol:** unchanged as the only gate (`gpt-6.2-sol`, high). Each rerun reads the whole change, never only the fix.
- **Two Sol rounds that did not end clean:** stop patching. Astra names the root cause from a small packet, the builder fixes that, and Sol gets one more round. The Sol tool refuses that round without `--after-root-cause`.
- **A third that does not end clean:** Mason chooses in plain words: simplify, split, park or go on. The tool refuses a fourth without his entry, and only an entry with the line `**Sol rerun approved by Mason:** yes` counts, so a decision to park never starts a review.
- **Ordinary code:** one Terra review as before. If a second run still shows a serious finding, name the root cause before a third. This one is a written rule; no tool enforces it.
- **Astra is not the gate.** It costs about 4 times Sol per token and has not been compared with Sol on the same code. Moving the gate needs that comparison and a new decision.
