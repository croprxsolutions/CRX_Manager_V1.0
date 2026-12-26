# Behavior contract: crew cannot read the activity feed (known-issue item 10)

Read at commit `bdcb98c57` (staging). Source: `docs/manual/known-issues.d/2026-11-27-applicator-crew-lockdown-review-notes.md` (removed 2026-12-23, now in KNOWN_ISSUES.md, [old copy](https://github.com/croprxsolutions/CRX_Manager_V1.0/blob/3b63191458ad159cf7718e2b4454d6e63036d160/docs/manual/known-issues.d/2026-11-27-applicator-crew-lockdown-review-notes.md)) item 10; Mason 2026-12-01 "yes to all", item 10 first.

## Outcome and authority
- Business result: an applicator, a driver, an entity recipient or any other role outside admin, sales rep and office (which includes a dispatched crew member of those roles) can no longer read `activity_feed` rows. Invoice-post, returned-check, payment, refund and write-off rows carry dollar amounts and customer names in free text `description` (for example `Posted INV-1 for $123.45`, `Returned check 1001 $50`); the feed has no amount column to hide, and the writers are many and still growing, so hiding by event type or by "contains $" would miss the next writer.
- Smallest change: ONE new migration that does `ALTER POLICY activity_select` so SELECT needs an active profile whose role is `admin`, `sales_rep` or `office`. Same policy name, same `authenticated` role, no new table, function, view, flag or lock. Files: one migration, its record under `docs/reference/migrations.d/`, a changelog note, `src/lib/rlsContracts.test.ts`, a real-schema prover under `scripts/smoke/`.
- Who may read after: admin, sales rep, office. The only app read of the feed is the Customer timeline (`CustomerDetail.tsx`), and the `customers` route is limited to `admin, sales_rep, office` (`appPages.tsx`). Nobody else has a feed screen, so no screen loses data.
- Writes unchanged: `activity_insert` is untouched; `logActivity` and the label-rate override log INSERT without reading the row back. SECURITY DEFINER writers run as the table owner and are not subject to this policy. The Edge Functions use the service role.
- `office` is written as a role-name test (not `is_office()`) because the office-role migration `20270405130000` is not applied live yet: the policy must not depend on a helper that live lacks, and must not strand office users when that migration lands.
- No quote, booking, purchasing or chemical billing writer is touched; this is a read policy only.

## State and failure
- Existing rows: untouched. After the change an active admin, sales rep or office profile reads exactly the rows it read before; everyone else reads none.
- Rollout: the deployed app never reads the feed as crew, so old bundles break nothing. Recovery: a reviewed corrective migration restores `USING ((SELECT public.is_active_profile()))`; that re-opens the dollar amounts to crew, so it needs Mason's yes.
- Timing: a policy change takes a brief lock; the preflight pins the current policy text and refuses any other SELECT policy so a changed live policy is never overwritten.
- Out of scope, named: free-text amounts in other tables are covered by their own policies and are not changed here.

## Delivery
Database-only PR, compatible with the deployed app (it never reads the feed as crew). No live apply here.

## Proof cases (real migrated database, as each caller)
1. When an active applicator, driver or entity recipient selects from `activity_feed`, then 0 rows, including a row `Posted INV-1 for $123.45`.
2. A dispatch grants nothing here: the rule is by role only, as in #2702 (admin and sales rep always read office data, crew roles never do), so an applicator with a live dispatch reads 0 rows and an admin who is also dispatched still reads.
3. When an active admin, sales rep or office profile selects, then it sees the row.
4. When a deactivated admin selects, then 0 rows.
5. When an applicator inserts its own row, then it succeeds (writes unchanged); inserting as someone else still fails.
6. Re-running the migration is refused by the preflight; a second SELECT policy makes it refuse.
7. Mutation: restoring the old policy makes cases 1 and 2 fail.

## Open business decisions
None new: Mason ordered "hide the dollar amounts from crew" (2026-12-01). Drivers and entity recipients also lose the feed, which no screen of theirs reads; recommended.

## Challenge result (Astra, high, 38 findings, 2026-12-01) and how each was settled
- Dual-role (dispatched sales rep or office): settled by the rule above, which matches #2702's views (`is_admin() OR is_sales_rep()` first). Contract text corrected. "Crew" means roles outside the three office roles.
- "Another reader called ActivityFeed": it reads `note_activity_log`, a different table (`ActivityFeed.tsx` line 30). Other readers of `activity_feed` rows: `get_field_dashboard` and `operational_dashboard_summary` (both refuse everyone but admin and sales rep), `get_customer_summary` (returns only the newest timestamp). No crew-callable function returns feed text.
- A FOR ALL policy: the preflight already refuses any other policy with command SELECT or ALL; the prover now plants a FOR ALL policy.
- Check-then-alter race: the migration now takes ACCESS EXCLUSIVE on the table before its checks, held to commit.
- `office` literal: `profiles.role` is text with a CHECK list, so the comparison is valid before and after the office-role migration; the prover replays the office migration and plants an office user.
- Declined: false-empty timeline for crew (no crew route reaches it), cached screens after demotion, rollout monitoring and recovery ownership (the live apply belongs to the merge captain under `ship.md`), table-wide scope for office readers (unchanged from today).
