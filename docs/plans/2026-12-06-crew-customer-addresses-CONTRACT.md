# Crew customer addresses: behavior contract

Status: settled after one cold challenge (Astra gpt-6.2-astra high, 30 findings, 2026-12-06; settlement in §5). Read at
`origin/staging` 344d9caa6; local Docker copy rebuilt from the same commit.
Follows PR #3142 (crew customer columns, open; its contract lands with it), which left `customer_addresses` open.

## 1. Outcome and authority

**Business result:** field crew stop receiving every customer's address book. Today `addresses_select` on
`public.customer_addresses` is `is_active_profile()` (`20260727174657`), so every active account, drivers and applicators
included, reads every address of every customer: address line, city, state, zip, delivery notes, latitude and longitude.
Found by the security review of #3142.

**Established decision this changes (cite):** KI-73 in `docs/manual/KNOWN_ISSUES.md`, To-Do row 11.7, ACCEPTED AS IS by
Mason 2026-11-08: "drivers keep the delivery address (FieldStop) even past the delivery date, and applicators keep theirs;
no later change". The rejected fix tied addresses to `customers_select`, which would hide the address from a driver on an
overdue delivery (Sol). This contract keeps what that decision protected (§2) but narrows everything else, so it is listed
under Open business decisions.

**Readers (inventory of `src/`, `supabase/functions/`, `api/`; routes from `src/appPages.tsx`):**

| Reader | Roles that reach it | Rows | Columns |
|---|---|---|---|
| `FieldStop.tsx` `readStopAddress` (My Route stop) | admin, sales rep, driver | the stop's `delivery_address_id` | address_line, city, state, zip, latitude, longitude |
| `DeliveryDetail.tsx` load (`deliveries/:id`) | admin, sales rep, office, driver | the delivery's `delivery_address_id` | `*` |
| `DeliveryDetail.tsx` edit pickers | admin, sales rep (`canEdit`) | every address of the customer | `*` |
| `Deliveries.tsx` load sheet | admin, sales rep, office (driver view returns before it) | addresses of the listed deliveries | id, address_line, city, state, zip |
| `NewDelivery.tsx` | admin, sales rep | the customer's addresses | `*` |
| `OrderDetail.tsx`, `Orders.tsx` | admin, sales rep, office | the order customers' addresses | `*` |
| `CustomerDetail.tsx` | admin, sales rep, office | the customer's addresses | `*` |

No applicator screen reads `customer_addresses`. No PostgREST embed reaches it (only FK: `deliveries.delivery_address_id`).
Edge Functions and `api/` do not read it.

**Facts (local Docker, every migration replayed, `pg_policies` / `pg_proc` / `pg_class`):**
- Policies: `addresses_select` SELECT TO authenticated `( SELECT is_active_profile() AS is_active_profile)`; the only
  SELECT/ALL rule. Writes: `addresses_insert/update/delete` (office roles plus the `caller_page_allowed('customers')` gate,
  `20270417091500`). RLS on, not forced.
- Grants: `authenticated` SELECT (no write grant), `metabase_ro` SELECT (not BYPASSRLS, not in `authenticated`: 0 rows
  before and after), `service_role` all. `anon` has no grant: refused before and after (prover).
- SQL readers: `_create_delivery_with_items_replay_impl_20261015` (behind `create_delivery_with_items`), `save_customer`, `get_team_board_deliveries`, all `SECURITY DEFINER` (run as
  owner, unaffected). No view, trigger or other table's policy reads `customer_addresses`.
- `del_select` on `deliveries`: `is_admin() OR is_office() OR is_sales_rep() OR assigned_driver = auth.uid()` (no active
  check on the driver branch). The planner runs the new EXISTS as one hashed scan of the caller's deliveries
  (`idx_deliveries_driver`) per query; a read by id still uses the primary key.
- `is_admin()`, `is_office()`, `is_sales_rep()` each require `profiles.is_active = true`.

**Design (smallest change):** one `ALTER POLICY addresses_select` (no view: every column is something a driver needs for
the stop, so rows are narrowed, not columns):

```
(SELECT is_admin() OR is_office() OR is_sales_rep())
OR ((SELECT is_active_profile()) AND EXISTS (SELECT 1 FROM deliveries d
      WHERE d.delivery_address_id = customer_addresses.id AND d.assigned_driver = (SELECT auth.uid())
        AND d.deleted_at IS NULL))
```

- Admin, office and sales rep: every address, as today.
- Anyone else: only the addresses that deliveries assigned to them go to, any status, any date (keeps the 2026-11-08
  overdue-delivery protection); a soft-deleted delivery no longer counts (no driver screen shows one). Authority follows the assignment, as `del_select` does for the delivery itself, so it
  has no role check: whoever is assigned a delivery needs its destination. In practice that is drivers (the assignment
  picker offers driver, admin and sales rep). A job-only applicator has no delivery and reads none. The
  `entity_recipient` role (allowed by `profiles.role`) has no address reader in `src/` and reads none unless assigned. `is_active_profile()` keeps today's
  requirement that a deactivated account reads nothing (`del_select`'s driver branch does not check it).
- Writes (`addresses_insert/update/delete`), grants, data and function bodies are unchanged.

**Who may act / locators:** read-only change. The screen sends only an address id; the server derives the caller from
`auth.uid()` and the delivery link itself.

## 2. State and failure

- **Existing rows:** no data change. A driver keeps every address on a delivery assigned to them, including completed,
  cancelled and overdue ones. Addresses with no delivery to that driver disappear for the driver.
- **Reassignment:** when an admin or sales rep moves a delivery to another driver (DeliveryDetail edit), the new driver
  reads its address on their next read; the old driver keeps it only while another delivery assigned to them goes to the
  same site (access ends with the last link). Same as the delivery itself (`del_select`).
- **Available deliveries:** a driver sees unassigned deliveries only through `get_available_deliveries_for_driver`
  (definer); taking one assigns it, and the stop address then reads normally.
- **Rollout:** database only, no screen change. After merge the staging `Database` workflow applies it to staging; live
  gets it with the release, through the guarded apply script (Mason's yes at release time). The deployed app's driver
  reads are all by the delivery's own address id, so nothing a driver sees changes and no app version must land first.
  First checks after the live apply: a driver's own overdue stop still shows its address; an unrelated address is not
  readable.
- **Recovery:** a targeted forward fix is preferred. Full reverse (a reviewed corrective migration restoring
  `USING ((SELECT is_active_profile()))`) re-opens every address to every active account, so it needs Mason's yes.

## 3. Delivery

One migration PR into `staging`. Not applied live by this work.

## 4. Proof cases (local Docker, every migration replayed, test data only)

1. When a driver reads `customer_addresses`, then they get exactly the distinct addresses of deliveries assigned to them
   (scheduled, completed, and overdue; a site shared with another driver's delivery included), and none of another
   driver's, an unassigned delivery's, or an address with no delivery.
2. When a driver runs FieldStop's and DeliveryDetail's exact queries for their stop, then the row comes back with the same
   payload as before.
3. When an applicator (assigned or dispatched) reads `customer_addresses`, then 0 rows.
4. When admin, office or sales rep read, then every address, payload identical to before.
5. When a deactivated driver reads, then 0 rows (as before). When `anon` reads, refused or 0 rows (as before).
6. When a delivery is reassigned from driver K to driver K2, then K2 gains its address and K loses it (no other K
   delivery goes there).
7. When the migration runs outside one transaction, or `addresses_select` is not the expected rule, or another read rule
   exists, then it refuses and changes nothing. Re-applying is refused.

**Reviewer round (rls-security, migration-drift, compliance: 0 BLOCKER/HIGH):** applied the per-query wrap of the
office-role check (was per row), the soft-deleted-delivery filter, the stricter postflight lookup, and doc fixes
(RLS guide row, KI-73 bullet, contract-matrix applicator row, grants and plan wording). Live checks before the release
apply, read-only: Postgres major version and the deparsed rule text, the four helper bodies and `del_select` match this
file's evidence; the live ledger order (the apply script also refuses out-of-order stamps).

**Results (2026-12-06, local Docker built from `origin/staging` 344d9caa6, 480 post-baseline migrations replayed):**
`node scripts/smoke/prove-crew-customer-addresses-real-schema.mjs` prints `CREW_CUSTOMER_ADDRESSES_PROOF_PASS`. Cases 1-7
pass as written: K reads A1, C1, E1 with unchanged payloads (FieldStop and DeliveryDetail queries included), K2 reads B1
and the shared E1, applicators and the deactivated driver read none, admin/office/rep unchanged, anon refused before and
after, reassignment moves C1, write rules unchanged, autocommit / unknown rule / changed rule / RLS off / re-apply refused,
the rollback restores every read. Not run: the driver screens in a browser (no screen changes; the prover runs their
exact queries).

## 5. Cold challenge settlement (Astra, 30 findings)

- **Corrected:** #1 postflight placeholder (filled with the rule text the database deparses); #3 applicator assigned a
  delivery (§1: authority follows assignment; proof case 3 is the job-only applicator); #9 reassignment actor is admin
  or sales rep; #11 shared sites (access ends with the last link; proof fixture has a site on two drivers' deliveries);
  #28 rollout path and first live checks; #29 full reverse needs Mason's yes, forward fix preferred.
- **Disproved with evidence:**
  - #2, #15 (applicators' destination): the only foreign key into `customer_addresses` is
    `deliveries.delivery_address_id`; jobs locate work by `fields` (centroid, boundary, legal description) through
    `job_fields`. No applicator path reads an address-book row. The 2026-11-08 phrase "applicators keep theirs" belongs to
    the KI-73 job-access work (#1650), whose applicator change was record fields.
  - #8, #10: the packet's database listing came from a build still replaying migrations. Re-captured after the full
    replay (§1 facts): `del_select` includes `is_office()`; write rules carry `caller_page_allowed('customers')`.
  - #16, #17: `get_team_board_deliveries` returns `address_line` only for admin/sales rep or the caller's own assigned
    deliveries (same set as the new rule); `get_available_deliveries_for_driver` returns the farm's shipping/billing text
    from `customers` (Mason, #2018), never `customer_addresses`. `save_customer` and `create_delivery_with_items` write;
    neither returns address rows to crew. All definer; unaffected by RLS.
  - #18: PostgREST embeds apply the embedded table's RLS, and the only relationship is from `deliveries`.
  - #23, #25, #27: the prover runs every case as `authenticated` with JWT claims, including autocommit refusal, and
    records before/after payloads (§4 results in the PR).
- **Declined (pre-existing, unchanged by this rule):** #5 past deliveries read the live address (decided 2026-12-04,
  follow-up #3082 freezes it); #6 the extra columns (`customer_id`, `label`, `is_default`, `created_at`) describe a site the
  driver already visits; #7 office roles keep today's role-based read; #12 delivery/address customer match is a writer rule
  (`create_delivery_with_items` validates it) and the driver goes where the delivery points either way; #13, #14, #19-#22
  screen behavior for no-site, empty-site, mid-edit and open-stop cases is unchanged for a driver's own stop; #24, #26 same
  catalog-text preflight and 1s lock pattern as #3142 and `20270308040000`, index probe per row; #30 an `is_driver()`
  check would hide a stop from anyone else assigned it, unlike `del_select`.
- **Decisions:** #4 (how long a driver keeps past stops) is settled by Mason 2026-11-08 ("even past the delivery date");
  the reversal itself is the open decision below.

## Open business decisions

1. **Narrowing the address rule Mason accepted as-is on 2026-11-08 (KI-73).** Options: (a) narrow as above: drivers keep
   every address on their own deliveries, past ones included; applicators see none (no applicator screen uses them);
   (b) keep the 2026-11-08 acceptance and close this PR. Recommendation: (a), because it keeps exactly what the 2026-11-08
   decision protected (the driver's overdue stop) and removes the rest.
   **Answer (Mason, 2026-12-06): (a), "yes, narrow the address reads".** Covers landing under the normal gates; the live
   apply needs its own yes.
