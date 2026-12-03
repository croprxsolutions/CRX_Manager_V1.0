## 2026-12-03 - Tighten whole-item follow-up proof

- #2865 checks that split billing covers exactly the two delivered units and that every whole-item refusal reports SQLSTATE `23514` with its expected message. Node syntax check passed; the real-schema Docker proof passed (WHOLE_ITEM_FOLLOWUPS_PROOF_PASS).
