## 2026-12-25 — Split Billing leaves off a field recorded at 0 acres (#3269)

**Decision (Mason, 2026-12-25):** "Leave Jones off", chosen on a card. A field a job's spray record has at 0 acres is left off the split, and the growers of the other fields are billed. The card's example, with made-up names: a job covers two growers; 30 acres are sprayed on Smith's field, and Jones's 40-acre field is recorded at 0. The split bills Smith.
**Why:** Transfer to Invoice already bills only the sprayed fields, and the two ways to bill a job must agree.
**What this forbids/implies:** the rule is in the database (`20270505100000_split_billing_sprayed_fields_and_farm_acres.sql`), not only on the screen. A field above 0 acres may not be left off. A job whose record kept no acres (an older one, or one completed with no planned and no sprayed acres) is billed by the acres typed, as before.
