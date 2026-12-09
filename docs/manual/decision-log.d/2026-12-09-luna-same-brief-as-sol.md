## 2026-12-09 — Luna gets the same review scope and brief as Sol

**Decision (Mason, 2026-12-09):** "give luna the same instructions as we give sol on the scope etc and what is done on handoffs."

- Every whole-branch Luna round reviews the same sanitized packet Sol reviews: both full trees, not only the diff.
- Luna and Sol read one shared brief: failure classes, trust rules, severity rules and business facts.
- Problems a change did not create (Mason picked "List as follow-up"): Sol and Luna tag a defect in code the branch leaves unchanged from its base `[PRE-EXISTING]`; it becomes a tracked issue instead of blocking. Anything the change adds, widens, makes newly reachable or copies still blocks. Release reviews keep their existing release rules.
- Both are told what the change must do: when the branch carries a plan contract, they check the code against its goal and rules. The builder's reasons why the code is safe are still never given to a reviewer.

**Why:** Sol blocked about as often after a clean Luna loop as with no Luna. Over half of Sol's findings on Luna-cleared branches needed code outside the diff, and Luna graded severity by a different bar.

**What this implies:** the Sol gate, its proof and its 24-hour life are unchanged. Luna stays advisory.
