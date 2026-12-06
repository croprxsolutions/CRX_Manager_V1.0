## 2026-12-06 — Field 2.2: the tank 5% allowance is measured on gallons used

**Decision (Mason, 2026-12-06):** Mason pasted a review of PR #3027 into the follow-up session for PR #3145 and told it to build it. That review says: keep Mason's 5% decision and measure the 5% on gallons actually used (tank minus leftover), and still refuse a leftover bigger than the tank. Example from that review: a 300-gallon tank with 200 gallons left allows spray records up to 105 gallons and refuses 115.

- Built in `20270417160000_field_used_gallons_and_crew_prompts.sql` (PR #3145), proven by prover case 9g.
- Taha asked on #3145 for Mason to confirm "5% of the gallons used" (it also tightens the rule: 300-gallon tank, 205 left, 100 recorded passed before and is refused now, limit 99.75). This entry records the instruction Mason gave; his direct confirmation is asked for in the same session.
