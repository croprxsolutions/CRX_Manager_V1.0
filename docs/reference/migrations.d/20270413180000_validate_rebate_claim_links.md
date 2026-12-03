**LOCAL CANDIDATE — NOT APPLIED.** `20270413180000_validate_rebate_claim_links.sql` (SQL sha256: `f82e2d30f38816d0a1a4dcbca327b3c7169557a61c43989fdbc247ce5a80963c`). Validates the selected payer and explicit program product on new admin and sales-rep rebate claims. Existing Bill Split rules supply the effective customer shares. The migration also mirrors the Rebates page restriction on program and claim reads and creation.

The existing RPC signature, saved receipts, optional links, claim transitions and program management are preserved. The database phase follows the migration that routes browser claim writes through the RPC. The separate screen phase follows the database change.

For rollback, restore the previous wrapper and expected read policies in a reviewed forward migration. Keep the earlier direct-claim-write restrictions in place. Existing claims require no data migration.
