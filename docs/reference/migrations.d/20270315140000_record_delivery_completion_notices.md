**APPLIED LIVE 2026-12-03 12:43:55 UTC (6:43 AM Central)**, ledger version `20261203124355` carrying name `20270315140000_record_delivery_completion_notices` (release v0.2.2, #3012; read-only ledger check 2026-12-03). `20270315140000_record_delivery_completion_notices.sql` (SQL sha256: `35c9a0d6bf76ce5183dd03ef0bc83219c5720dc2cd12eeee4565290d01311282`) registers a saved interactive delivery completion for its checked follow-up sender. The existing completion-history sequence supplies the durable identity. The original signed-in actor and receipt must still be authorized to send.

The ordinary completion response, legacy arguments, proof-of-load inputs and offline recovery remain compatible.

Install after proof-of-load and whole-item quantity enforcement. The migration checks that the whole-item triggers on orders and deliveries are active before creating any objects. A sealed local replay refused installation when the delivery trigger was temporarily disabled and verified the rollback restored the rule.

Old screens continue their current sends. The database comes before the separate screen cutover. Roll back the screens first and keep the database entry points available to cached clients. Do not remove recorded notices or completion receipts.

The local proof invokes both completion operations and the checked sender with invented users and deliveries, then checks simultaneous requests using independent database sessions. Run `node --experimental-strip-types scripts/smoke/prove-delivery-completion-notice-concurrency-local.mjs` only against this checkout's sealed local walkthrough.

The original app's browser compatibility proof uses `delivery-completion-legacy.spec.ts` in this branch. In the separate screen cutover, `delivery-completion-notices.spec.ts` rehearses database-side rollback with a cached screen. It temporarily installs this branch's `scripts/smoke/delivery-completion-notice-disable.sql` in the local walkthrough. Both completion signatures and existing notice records remain available. The cached screen still saves the delivery and records the alert failure for review. The test restores the active sender afterward.
