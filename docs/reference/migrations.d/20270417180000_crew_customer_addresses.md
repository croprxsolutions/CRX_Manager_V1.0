**APPLIED LIVE 2026-12-10 05:19:46 UTC (11:19 PM Central, 2026-12-09)**, ledger version `20261210051946` carrying name `20270417180000_crew_customer_addresses` (release v0.3.0, #3314, row 24 of 49; read-back 2026-12-10: 49 ledger rows, names equal the release files in stamp order). `20270417180000_crew_customer_addresses.sql` (LF-normalized SQL sha256: `0d4e5456497425addd0aa2393a2e95f326ae63c36c7332eca977baf66319ce96`). Crew customer addresses (contract `docs/plans/2026-12-06-crew-customer-addresses-CONTRACT.md`; follows PR #3142; KI-73 address bullet, To-Do 11.7).

## What changes

`addresses_select` on `public.customer_addresses` changes from `is_active_profile()` (`20260727174657`) to: admin, office or sales rep (checked once per query); or an active profile reading the address that a delivery assigned to them (`deliveries.assigned_driver = auth.uid()`, not soft-deleted) goes to, any status and any date. Write rules, grants, function bodies and data are unchanged; the three SQL readers (`_create_delivery_with_items_replay_impl_20261015` (behind `create_delivery_with_items`), `save_customer`, `get_team_board_deliveries`) are `SECURITY DEFINER`. No app change.

The preflight refuses autocommit, any extra `customer_addresses` read rule, an `addresses_select` that is not the `20260727174657` rule (so a re-apply is refused), and RLS off; it holds `customer_addresses` ACCESS EXCLUSIVE to commit (1s lock_timeout; on timeout nothing changes and the apply is re-run). The postflight checks the one read rule's exact text, then prints `POSTFLIGHT_OK`.

## Behavior and recovery

Drivers keep the stop address on My Route and Delivery Detail for every delivery assigned to them, including completed and overdue ones (not soft-deleted ones); when an admin or sales rep reassigns a delivery, the new driver gains its address and the old one keeps it only while another of their deliveries goes there. Applicators, and drivers for other drivers' or unassigned deliveries, stop reading addresses. Admin, office and sales rep reads are unchanged. Recovery: prefer a targeted forward fix. The full reverse (a reviewed corrective migration running `ALTER POLICY addresses_select ON public.customer_addresses USING ((SELECT public.is_active_profile()));`) re-opens every address to every active account and needs Mason's yes.

## Proof

`node scripts/smoke/prove-crew-customer-addresses-real-schema.mjs` (Docker, network-disabled, migrations replayed up to this file, crew read-path fixture plus office, a second driver, a deactivated driver, eight addresses and eight deliveries, one soft-deleted). Success prints `CREW_CUSTOMER_ADDRESSES_PROOF_PASS`.
