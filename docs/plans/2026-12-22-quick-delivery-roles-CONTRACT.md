# Behavior contract: who creates a quick delivery

Date: 2026-12-22. Migration `20270430160000_quick_delivery_roles`, built on the `20270405130000_m8_office_role` bodies.

## Outcome and authority

- **Rule (Mason, 2026-12-22):** quick deliveries are created by admins, sales reps and office staff, not drivers. Applicators, other profiles, deactivated users and callers with no sign-in are refused. The server and the Deliveries screen (`canQuickDeliver` in `src/pages/Deliveries.tsx`) hold the same list.
- **Smallest change:** re-emit two functions with that one role list:
  - `create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean)`, the one the app calls (its refusal stays the plain code `INSUFFICIENT_ROLE`);
  - `_create_quick_delivery_intent_impl_20260802(...)`, the private step behind it, whose refusal message names the roles on the list.
- **The server decides the actor and role** from the sign-in and the active profile. The screen sends a customer, product lines, an optional driver, a date and a note. A driver may be *assigned* to a quick delivery.
- No table, column, policy, grant, flag or screen change.

### What reaches these functions

| Path | Under this rule |
|---|---|
| `QuickDeliveryModal` on the Deliveries page | The only app caller; it opens for admin, sales rep and office. A window left open while someone's role changes gets the server's refusal. |
| Edge Functions, scheduled jobs, the offline queue | None calls either function. |
| `_create_quick_delivery_intent_impl_20260802` | Reached only through `create_quick_delivery`. It holds the same rule, so the two layers agree. |
| A server-side call with no signed-in user | Refused (`AUTH_REQUIRED`). |

## State and failure

- **A driver retrying an old receipt is refused like any other driver call** (`INSUFFICIENT_ROLE`), before any saved receipt is read. The checks before the role check keep their order: no sign-in, then a request naming someone else as the person acting (`ACTOR_MISMATCH`). There is no reason to treat the retry differently: a receipt lasts 24 hours, and a delivery already made stays, with its driver able to see, confirm and complete it.
- **The person's role now is what counts, not their role when they sent it.** A driver who has since become a sales rep gets their own receipt back; a sales rep who has since become a driver is refused.
- **Retries by the allowed roles do not change.** While the receipt is stored: the same person, key and details returns the first result and writes once; changed details are refused with the first result attached (a sales rep only while the customer is assigned to them, otherwise `DELIVERY_SCOPE_DENIED`); another person's key is refused; a receipt with no owner recorded is never replayed, only refused in the same way. A request sent with no key, or after its receipt expired, is a new request.
- **A role change while the request waits on its retry key:** the role is read on arrival, and the private step reads it again after the wait for a first call and for a matching retry, so a person made a driver during the wait is refused there. The changed-details and no-owner answers are given before the private step, from the role read on arrival. Those answers are refusals too, and nothing is written.
- **Existing rows:** applying or reversing the migration reads and changes none.
- **Not changed:** signature and defaults, retry key rules, `search_path`, owner, grants, prices, credit and stock warnings, commissions, invoice draft, audit rows.

## Delivery

Database only; no app change goes with it. Recovery: `scripts/smoke/quick-delivery-roles-reverse.sql` restores both `20270405130000` bodies exactly and touches no row. Deliveries already made stay either way. The reverse file leaves the migration ledger row in place; that row is a separate step before any re-apply.

`20270405130000_m8_office_role`'s own reverse file pins the bodies this change replaces, so it refuses until this change is reversed first. That is the intended order.

## Proof cases

On a full-chain local replay, as the signed-in `authenticated` caller: `scripts/smoke/prove-quick-delivery-roles-real-schema.mjs`. A refused call raises an error, so its transaction keeps nothing it did; the cases check which error is raised.

- P1 When an admin, sales rep or office user creates a quick delivery, with and without an invoice, and also when stock is short, then every row written equals what the `20270405130000` version wrote for the same request. Compared column by column in every table the request writes, except generated ids, document numbers and clock times; links between the new rows are compared by position.
- P2 When any of them retries with the same key, then the first result returns and nothing more is written.
- P3 When a driver calls, with or without a key and naming themself as the driver or not, then `INSUFFICIENT_ROLE`.
- P4 When a driver retries a stored receipt, with the same or changed details, or one with no owner recorded, then `INSUFFICIENT_ROLE` and no receipt detail in the error.
- P5 When an applicator or a deactivated admin, rep or office user calls, then `INSUFFICIENT_ROLE`; when a caller with no sign-in calls, then refused (the public role has no right to run it; a server caller with no user gets `AUTH_REQUIRED`).
- P6 When a driver has become a sales rep, then their own receipt returns; when a sales rep has become a driver, then refused.
- P7 When an allowed user changes the details or meets a receipt with no owner, then `IDEMPOTENCY_INTENT_MISMATCH`; when they use another person's key, then `IDEMPOTENCY_ACTOR_MISMATCH`; when a sales rep changes the details for a customer who is not theirs, then `DELIVERY_SCOPE_DENIED`. The same answers as the `20270405130000` version.
- P8 When a sales rep is made a driver while their first call, or their matching retry, waits on the retry key, then refused.
- P9 When a quick delivery is assigned to a driver, then that driver sees it, starts it and completes it, also one created before the migration.
- Catalog: only the reviewed text differs between the old and new bodies; attributes and grants are unchanged; the file refuses to run outside one transaction or over a drifted body; the reverse restores both bodies and the migration applies again.

## Release steps

- Re-key the cost-exposure allowlist entry for `create_quick_delivery` with a key read from live after the apply. The change is role checks and one message; no cost field is added to a reply or an error.
- Write and run a live smoke chain for `create_quick_delivery`: the registered chain that covers it is for containers only.

## Challenge (gpt-6.3-astra, high, 2026-12-22; packet review, 24 items)

- Corrected: the order of the refusals, the two kinds of missing sign-in, what a retry with changed details or an unowned receipt returns, how long a receipt protects, when the second role check runs, how P1 compares rows, and P9 for a delivery that already existed.
- Answered: receipt helpers and incomplete receipts are on lines this change does not touch, and P1, P2 and P7 compare them with the `20270405130000` version.
- Named "decision" by the reviewer, not a business choice here: when a role change takes effect during a running request (stated above).
- Declined: receipt checks for a role that is not on the list. One readable rule per function.

## Open business decisions

None.
