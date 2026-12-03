**APPLIED LIVE 2026-12-03 14:25:03 UTC (8:25 AM Central)**, ledger version `20261203142503` carrying name `20270413160000_activity_feed_office_roles_only` (release v0.2.2, #3012; read-only ledger check 2026-12-03). Applicator crew lockdown follow-up (known-issue item 10): `20270413160000_activity_feed_office_roles_only.sql` (SQL sha256: `f48af0710444d202893d091a8fbdcd0f8c054074679687f8ec3b89d15dd4a626`). Narrows who can read `activity_feed` from every active profile to active admins, sales reps and office profiles, so applicators, dispatched crew, drivers and entity recipients no longer see invoice and payment dollar amounts in the feed text.

## What changes

One policy: `activity_select` on `public.activity_feed` (SELECT, `authenticated`). It now needs an active profile whose role is `admin`, `sales_rep` or `office`. `office` is a role-name test rather than `is_office()`, so the file does not depend on the office-role migration. Nothing else changes: `activity_insert`, grants, data, functions and views stay as they are, and server-side writers (SECURITY DEFINER functions, Edge Functions) still write the feed.

The migration takes an ACCESS EXCLUSIVE lock on the table first (5s lock timeout), then refuses unless `activity_select` is exactly the earlier policy (`is_active_profile()`), no other policy that applies to SELECT exists, and it runs in one transaction. It prints `POSTFLIGHT_OK`.

## Behavior and recovery

The only screen that reads the feed is the Customer timeline, whose route is limited to admin, sales rep and office, so no screen loses data. The other readers of feed text (`get_field_dashboard`, `operational_dashboard_summary`) already refuse everyone but admin and sales rep.

To recover, a reviewed corrective migration may restore `USING ((SELECT public.is_active_profile()))`. That re-opens the dollar amounts to crew and needs Mason's yes.

## Proof

`node scripts/smoke/prove-activity-feed-office-roles-only-real-schema.mjs` (Docker, never touches live). Contract: `docs/plans/2026-12-01-activity-feed-hides-money-from-crew-CONTRACT.md`. Success prints `ACTIVITY_FEED_OFFICE_ROLES_PROOF_PASS`.
