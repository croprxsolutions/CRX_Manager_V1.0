**LOCAL CANDIDATE — NOT APPLIED.** No PR yet: `20270422100000_ingredient_acid_links_fill.sql` (SQL sha256: `bec008b7b0f66ed050a3cab9c7e3bd9e89bc3af757224685df82d6a21e24f598`). Data only: links the 31 salt and ester ingredient forms to their acid with the acid share, creates 16 acid records, flags 5 existing ones as acids, and renames the glufosinate-ammonium record (Mason, 2026-12-09, CMP2-9). No product ingredient row changes.

Apply after `20270421100000_merge_zeta_cypermethrin_duplicates.sql` if that lands first (stamp order). Pre-apply read-only checks (2026-12-09, live):
- 30/30 form CAS found once;
- the CAS-less form found once by name;
- no new acid CAS or name taken;
- 0 retired ingredients;
- 0 acid-equivalent rows;
- no duplicate active names among the forms;
- approver is an active admin.

Proof: `node scripts/smoke/prove-ingredient-acid-links-fill-real-schema.mjs` → `INGREDIENT_ACID_LINKS_FILL_PROOF_PASS`.
