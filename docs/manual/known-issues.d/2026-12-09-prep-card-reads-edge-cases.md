## 2026-12-09 — Prep card reads: small edge cases left as they were (Sol advisory, Office Prep card change)

**Severity:** LOW. **Area:** customer Call Prep card (`get_customer_prep_card`, `get_customer_purchase_summary`). **Status:** OPEN, deliberately not built on its own (see "Why no migration yet"). **Owner:** unassigned. **Tracked:** none yet.

Sol's advisory review of the Office Prep card change listed behaviours that were already in the functions before Office was added, so they affect admin, sales rep and Office the same. None is reachable with today's data sizes. Production bodies re-read on 22 Dec 2026 match the last file that wrote them (`20270423233000_office_reads_customer_prep_card.sql`; `20270424020000_m14_rep_scope_followup.sql` only mentions the card in a comment): card md5 `1b086570806ba3aab3f3e2ac6da2906a`, summary md5 `25018fb72a8f8c02cfc24515dfd5d468`.

### Why no migration yet (22 Dec 2026)

Fixing the small items below means replacing two live functions that read money, which needs the full migration gate (plan contract, both migration reviewers, the apply proof, Luna then Sol). The visible gain is close to nothing: ties on equal timestamps and a wrong error message for a bad season. Bundle them into the next change that has to touch these two functions anyway.

### Open, small and safe to fix together (no change to who reads what, no money figure changes)

- The latest conversation and the six verified facts have no tie-break when timestamps are equal. Add `id` as the last sort key (also on the facts' outer ordering). Contacts sort by primary then name; add `id` after name.
- The summary reads `p_season` (cast to integer) before it checks the role, so a malformed season gives a number error instead of the denial. Move the cast after the role check.
- Not a problem, dropped: "an inactive contact can list first when no contact is primary". The list only includes a contact that is active or primary, and a primary one must be active (`customer_contacts_primary_active_check`), so inactive contacts are never listed.

### Open, needs a business answer (not built)

- "Top by volume" ranks quantities of different units together before keeping ten (100 gallons can outrank 80 pounds). There is no neutral fix: ranking per unit, ranking by revenue, or dropping the list each changes what staff see. The unit is shown on every line today. Recommendation: leave as is unless staff report confusion; then show the top few per unit.
- The "Last conversation" line shows only the call type and date; the payload already carries its outcome and summary. Showing them changes the screen and was not requested. Recommendation: ask Deann whether she wants the outcome on the line.
- Unit labels are compared as typed, so `10 GL` and `5 Gal` of one product give a NULL `total_qty` and two volume rows instead of 15 gallons. Fixing it needs an agreed unit list.
- Office's fact list keeps the six newest facts that have text, so with many newer JSON-only facts it can differ from admin's six.
- The card's reads check role and activity only, so an Office user whose Customers page is hidden can still call them directly (the page toggle is a screen setting, not a database rule, as for every other definer read).
- Unknown units are bucketed together and `rate_unit` is used as the label when the sold unit is missing.
- The summary's mixed-unit `total_qty` is NULL for past seasons with no per-unit figure (the card's per-unit list is current-season only), and the screen type still declares `total_qty` as a number (no screen reads it).

### Accepted (decided, not to be changed)

- The card's A/R nets unapplied credit memos, as the customer page's AR Balance box does. Accepted by Taha as pre-existing (`docs/manual/decision-log.d/2026-12-10-office-prep-card-ar-nets-credits.md`); whether A/R should exclude them is a possible later question for Mason.
- Office gets no open-quote count, and only a fact's text (never its structured value) (Taha, 9 and 10 Dec 2026).

### Theoretical, left as known

- Cents are sent as JSON numbers (a value above 2^53 would round in the browser) and the totals are cast back to bigint (a sum above bigint would fail the call).
- A concurrent migration that creates an overload or replaces `profiles_role_check` in the same instant can slip between the apply checks and the commit; a defaulted `is_office` overload created after the preflight is not rechecked at the end.
- The apply's fingerprint strips carriage returns (applied files can carry CRLF), so a CR added inside a string literal is the one drift it cannot see.
- A refused plain `psql -f` apply exits 0 (use the runner or `-v ON_ERROR_STOP=1`).

### About past proofs (no action)

- The proof's past-season check compares Office with admin only, its bare `4200` search could match a random id, the e2e leaves a call's retry receipt behind until it expires, and the rollback proof's ledger row and role restore are loose ends of that one-off apply.
