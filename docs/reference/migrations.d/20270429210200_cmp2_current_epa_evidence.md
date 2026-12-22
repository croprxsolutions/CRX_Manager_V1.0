**LOCAL CANDIDATE — NOT APPLIED.** Brand vs Generic uses only current EPA evidence (#4068, #3989, #3984, #4070, #4167): `20270429210200_cmp2_current_epa_evidence.sql` (SQL sha256: `2571720f38932188d09ee2d64f01c8e8679139545ecde02f890125485562fdc3`). Adds one private read helper and re-emits six private comparison helpers. A registration cancelled in our registry or in EPA's answers supports no price, cost, match or build. Printed digits read from a replaced label need a fresh check. The generic switch counts a saved copy whose size moved into the brand's own family. No table, index, stored row, grant, entry point, signature or JSON shape changes. Contract: `docs/plans/2026-12-21-cmp2-current-evidence-CONTRACT.md`.

Needs `20270429160000` first, and goes in straight after it: a manual label review saved between the two would keep its printed digits. Before a live apply, confirm `cmp_label_events` is empty. If either file is restamped, keep this order.

Body pins (md5 of prosrc without CR):

| Function | Prior | New |
|---|---|---|
| `public._cmp_precision_current(public.product_parent_ingredients)` | `8798e7d2684ed59f1438bb6754f1127b` | `acf9124efa8989748fbc67e0dda0862b` |
| `public._cmp_epa_check(uuid,uuid)` | `aed1c760bf86d62a293b70d15b2bc348` | `cb1535be181a5e56250bf2b83cc79c5b` |
| `public._cmp_manual_warning(text,jsonb,text)` | `303197bffdade39ff51e4b48cfbae15d` | `c6b1856408a7155a8214a0ace2fa6ae0` |
| `public._cmp_price_for_size(jsonb,text,numeric[],int)` | `8b0932d97aa64b9ba0155bdf96f7d09a` | `efeb1627786469b79b3a7ec92771acf4` |
| `public._cmp_impact_v2(uuid,boolean)` | `dc433459f02bf5cf6d2ad035840d77d4` | `525948a9032d4a7d1016179499f5ce27` |
| `public._cmp_label_prepare(uuid,integer,jsonb)` | `25a0cde14902eee3673db9cccd893a73` | `dced3e11a2696c6f80e8251a868ef4bb` |
| `public._cmp_registration_evidence(text)` | new | `d8a749144c6ee3716119214223a5e6bc` |

Reverse: `scripts/smoke/cmp2-current-epa-evidence-reverse.sql` (one transaction). It restores the six prior bodies, which can price a cancelled registration, so it also takes both comparison readers away from `authenticated` until they are granted back. The ledger row stays, so a corrected version needs a new stamp. Proof: `scripts/smoke/prove-cmp2-current-epa-evidence-real-schema.mjs` on a full-chain replay; the manual-review chain (`smoke-cmp2-manual-label.sql`) also runs on the new bodies.
