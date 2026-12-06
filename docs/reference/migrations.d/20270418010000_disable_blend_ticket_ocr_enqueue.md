**LOCAL CANDIDATE — NOT APPLIED.** Issue #2563 item 1. `20270418010000_disable_blend_ticket_ocr_enqueue.sql` (SQL sha256: `cfefbfcbf4f445ecc4f5fba312ab42cb867f704d16253fb44723a913d01dccd5`) refuses new blend-ticket OCR queue inserts with `BLEND_TICKET_OCR_DISABLED`. The existing create RPC and its retry receipts keep their contract. Historical queue entries are retained.

At release, obtain Mason's yes, redeploy the disabled `process-blend-ticket` handler, then have Claude apply this file through the gated migration workflow straight after (an old browser tab can queue one more scan in the gap; re-run the release count after the apply). Confirm the stamp against the live ledger before release. A later reviewed migration can remove the queue trigger if Mason decides to restore scanning.

Run `node scripts/smoke/prove-disable-blend-ticket-ocr-real-schema.mjs` in the disposable database environment. Expected success token is `BLEND_TICKET_OCR_DISABLED_PROOF_PASS`.
