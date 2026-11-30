# Quote-to-cash remediation tracker (staging audit 2026-11-21)

Source: signed-in staging run on 2026-11-21 against `staging.croprxsolutions.app` (Supabase `fsnjredpmakbmhwowjjt`), synthetic "QA Q2C 1121" fixtures only. Staging ref at triage: `9a1c5b2d9`. All proof for these items runs on staging or a disposable database, never production.

Ownership rule: Taha owns quotes, bookings, invoices and billing until 2026-12-15 (Mason, 2026-11-19). Items in that area go to Taha as an issue or PR comment; agents do not build them.

| # | Item | Severity | Area | Owner | Disposition |
|---|---|---|---|---|---|
| F05 | Delivery can schedule/complete beyond the ordered quantity (ORD-2026-0017: 2 ordered, 3 delivered; DEL-00009 kept 10 after line dropped to 6) | HIGH | deliveries / stock | Claude | **Done on staging** — #2264 (migration `20270224100000`, staging only; reaches production with the release). Staging screen proof 2026-11-22 (ORD-2026-0034/0035, DEL-00031..33): Follow-up for a unit already on another open load refused in plain words, nothing created; partial completion, start-and-complete and Quick Delivery work on normal inputs. Left: "Remaining After" column, raw `ITEM_OVER_REMAINING_INCL_ACTIVE` text on New Delivery (screen PR), F05b #2272-#2275 |
| F06 | Job completion and its linked blend ticket both deduct stock (JOB-2026-0010 / BT-2026-0002) | HIGH | jobs / stock | Claude | Next after F05. Not covered by #2170 (that PR fixes missing stock rows, not double deduction) |
| F10 | Delivery edit drops tote, keeps cleared driver/address | HIGH (dispatch) | deliveries | Claude | Queued after F06 |
| F15 | Damaged return defaults to restock; message always says "restocked" | MED | returns / stock | Claude | Needs Mason: default for damaged goods |
| D11 | Short-close refused after a credited return (ORDER_HAS_RECEIVED_RETURN) | policy | orders | Taha | **In PR (A3)** — Mason's decision 14 (22 Nov): Cancel Remaining releases only the undelivered part. Migration `20270407110000` (local candidate): no longer refused for a received/credited return, a credit memo or a cancelled commission row; refused while a load is Started (`ORDER_LOAD_OUT`, names the load). Proof: `scripts/smoke/prove-cancel-remaining-a3-real-schema.mjs` |
| F11 | Stale tab completing rush pricing overwrites a finalized line price | HIGH | order pricing (feeds drafts) | Claude, check with Taha | Confirm with Taha it is outside his invoice work before building |
| F09 | Payer-switch repair on staging held | HIGH on main | invoices | Taha | Verified on staging; ships with the next release |
| F01 | Return credit uses order price, not billed price | HIGH | credit memos | Taha | Route to Taha |
| F02 | No way to record an outside cash refund against credit | HIGH | credit / payments | Taha | Route to Taha (needs Mason's rule) |
| F03 | Credit for externally billed shipments | HIGH | credit memos | Taha | Route to Taha; needs isolated fixture |
| F04 | Month-end summary misses allocation-ledger receipts | HIGH | payments / close | Taha | Route to Taha |
| F07 | Stale draft save erases freight | HIGH | invoice drafts | Taha | Route to Taha |
| F08 | Price change timing changes later drafts | HIGH | invoice drafts | Taha | Route to Taha (needs Mason's rule) |
| F12 | Fractional rush drafts lose a cent | MED | invoice drafts | Taha | Route to Taha |
| F13 | Commission payout preview counts uncollected orders | HIGH | commission | Taha | Route to Taha (billing-adjacent) |
| F14 | Payment-reversal guidance wording | HIGH (recovery) | payments | Taha | Route to Taha |
| F16 | Invoice number formatter past 9,999 | MED | invoices | Taha | Route to Taha; disposable-database proof only |
| F17 | Reprinted invoice shows renamed product | MED | invoice PDF | Taha | Route to Taha |
| F18 | Group invoice permission review | defensive | invoices / permissions | Taha | Private review; details kept out of this public file |
