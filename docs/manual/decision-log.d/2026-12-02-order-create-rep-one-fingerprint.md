## 2026-12-02 — #2836: one function fingerprint both ways; rollback receipt limit accepted

**Decision (Taha, 2026-12-02):** "#2836: one full check both ways, accept the receipt limit". `20270412130000` and its
rollback check one fingerprint on all three creators (`create_direct_order`, `create_rush_order`,
`create_direct_order_with_credit_notice`): body md5, owner, SECURITY DEFINER, settings, grants and the argument list
with its defaults, before and after. Default privileges and trigger definitions are out of scope. The rollback receipt
limit (a retry of a save that included a rep is refused as a different request after a rollback; the refusal carries
`order_id` and New Order opens the sale) is accepted by Taha, 2 Dec.
**Why:** Sol kept finding one more catalog detail the pins missed (defaults, settings, SECURITY DEFINER); one fixed
fingerprint ends that loop. The receipt limit creates nothing twice and only applies in an emergency rollback.
**What this forbids/implies:** the apply and the rollback refuse any function whose fingerprint differs from the
reviewed one; a change to default privileges or a trigger's definition is not caught by these checks.

**Follow-up (Taha, 2026-12-02):** "#2836: (b) accept, push". The check-then-drop window (a grant changed between the
fingerprint check and the drop would be restored) is accepted by Taha, 2 Dec, as a residual, the same as B18's accepted
check-to-lock gap. Taha closed Sol review on #2836 after round 5 (2 Dec); its open MEDs and LOWs are listed in the PR body.
