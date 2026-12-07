## 2026-12-02 — Turn off blend-ticket scanning (#2563 item 1)

The Blend Tickets list offers manual entry. This change removes the previously hidden scan upload and its OCR poll. The local Edge Function returns `410 BLEND_TICKET_OCR_DISABLED`. A new migration refuses new queue inserts and rolls back a legacy scan save in full. Manual saves and old retry receipts use the existing create RPC. Existing scans and queue entries are retained.

The existing Re-process OCR button remains in the file owned by #2769. Mason's yes is required at release to redeploy the disabled Edge Function and apply the reviewed migration.

The separate Docker migration prover reported `BLEND_TICKET_OCR_DISABLED_PROOF_PASS`. The gauntlet smoke test retains the save, soft-delete, and OCR commit checks for previously queued tickets and checks that the migrated schema refuses a new scan.
