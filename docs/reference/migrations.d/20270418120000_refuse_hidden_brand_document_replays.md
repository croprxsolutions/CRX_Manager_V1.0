**APPLIED LIVE 2026-12-10 05:19:55 UTC (11:19 PM Central, 2026-12-09)**, ledger version `20261210051955` carrying name `20270418120000_refuse_hidden_brand_document_replays` (release v0.3.0, #3314, row 33 of 49; read-back 2026-12-10: 49 ledger rows, names equal the release files in stamp order). `20270418120000_refuse_hidden_brand_document_replays.sql` (SQL sha256: `47f3977d27a27b9f073db7f1b3134180253c1720cd1ba8d9182ce38a122fbb3f`) refuses a document create retry when an admin has since hidden that brand's normalized web address.

The write still checks the signed-in actor, permission, receipt key and exact request. By design, a later hide of any document at the same normalized web address on that brand causes the server to refuse the replay. New receipts remember which matching links were already hidden when the original create finished. An intentional create with a fresh key still works. An unchanged retry still returns its original response.

Receipts issued before this migration only count hides with a timestamp strictly later than the receipt. A hide and create in the same request share a timestamp, so that hide still allows the replay. Within the 24-hour window for those receipts, a hide can be missed if its transaction started before the save and committed after it.

The existing metadata fix in `20270307220000_preserve_brand_document_reports.sql` keeps reports open when the normalized URL stays the same.

The function signature, grants and row-level security are unchanged. A forward rollback can restore the public function body from `20270306170000_brand_document_links.sql`. Its receipt reader ignores the additional field.

Run `node scripts/smoke/prove-brand-document-link-followups-real-schema.mjs` for the before-and-after checks and the existing grouping smoke in disposable Docker.
