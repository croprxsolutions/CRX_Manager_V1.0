**APPLIED LIVE 2026-11-28 19:31:11 UTC (1:31 PM Central)**, ledger version `20261128193111` carrying name `20270310150000_receiving_damage_notices_from_receipts` (release v0.2.0, #2727; read-only ledger check 2026-11-28). `20270310150000_receiving_damage_notices_from_receipts.sql` (SQL sha256: `ca963d910729e5fd524d3c3874b6a5ddc54fcaf969ca4b29fb4c0a359d4bdb1a`) builds interactive receiving damage notices from saved receipts.

The current purchase-order and Quick Receive callers keep their existing function signature. Active admins remain the recipients, and app users can still mark notices read.

The local walkthrough confirmed that both screens send notices from saved receipts. The local database proof exercised a multi-order batch, both legacy references, role refusals, a send failure, and reversal before retry. The Quick Receive fix also works with the previous database version.

The repository stamp allocator placed this migration after the highest stamp already in the queue. The preflight refuses to run if another migration changes the notice function first.

Roll back in a new migration by restoring the previous function and policies and the prior notification update grant.
