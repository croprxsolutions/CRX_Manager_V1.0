# Order deposits: a check taken on an order before delivery (T1.3)

This is the contract of the version that ships: **hold, show, release by hand**. It replaces the earlier contract of
this file, in which held money paid the order's invoices by itself. That design is kept on a local branch and is
not in this change; the automatic step is planned after the release.

## Outcome

Office or an admin takes a check on an order before anything is delivered. The money is held for that order: it
is the customer's prepay, and nothing can spend it while it is held. The order page shows what is held. Nothing
moves held money by itself: not a posting, not a cancel, not a return. To pay an invoice with it, a person
**releases** it (it is the customer's free prepay again) and then **applies prepay** on the existing Prepay path,
which is not changed.

**Smallest change.** A held deposit is ordinary customer prepay (`prepay_credits`) with a reservation on top. One new
append-only table, `order_deposit_entries` (`hold` / `release`), records the reservation. No money moves when a hold
or a release is written; the credit's balance is unchanged. No existing function body is re-emitted. One existing
writer is called: `_create_prepay_check_splits_replay_impl_20261015`, for the check's receipt (one check, one
receipt; receipt lock; closed-month check; Record Anyway). Apply Prepay and the early-pay rule are not called.

**Files.** `supabase/migrations/20270505020000_order_deposits.sql`, `scripts/smoke/prove-order-deposits-real-schema.mjs`,
`scripts/smoke/smoke-order-deposits.sql`, `scripts/smoke/order-deposits-reverse.sql`, records and reference docs.
Screens and generated types follow in the same PR.

## Who may act

| Action | Who | Server check |
|---|---|---|
| Take payment on an order (`take_order_payment`) | active admin, Office | role read in the function, held `FOR SHARE`; the receipt writer reads it again |
| Use customer prepay on an order (`move_prepay_to_order`) | active admin, Office | role read in the function, held `FOR SHARE` |
| Take a hold off an order (`release_order_deposit`) | active admin, Office | role read in the function, held `FOR SHARE`; anyone else `INSUFFICIENT_ROLE` |
| Apply released money to an invoice | whoever may apply prepay today | the existing Prepay path, unchanged |
| Read an order's deposit summary (`get_order_deposit_summary`) | admin, Office; a sales rep for a customer whose commission split names them | in the function |
| Read what is held for a customer (`get_order_deposits_held`) | same as the summary; refused when there is no signed-in user | in the function |
| The same rows with no role check (`_order_deposits_held`, internal) | no app role: EXECUTE revoked from PUBLIC, anon, authenticated, service_role | for a database function that made its own check (the statement) |
| The table itself | admin and Office may read rows; nobody writes it directly | RLS policy; no table grants |
| Change the customer of an order that has any deposit entry | nobody | trigger on `orders`, `ORDER_HAS_DEPOSITS` (rule 12) |
| Be told which orders hold a prepay credit, and how much, when spending it is refused | same as the summary | the one read rule, in the refusal (rule 14) |

The screen sends the order, the amount and the check number. The server derives the customer, the order total, how
much is held and how much goes to prepay.

## Rules that always hold

1. **Held is the ledger alone.** Held for an order on a credit = its hold entries less its release entries, never
   below zero. As of day D: the entries dated on or before D. The rule reads no invoice, payment, prepay
   application or reversal, so nothing done to one of those later (a void, a reversal) changes what was held on
   an earlier day (case F4), and prepay applied by hand is never counted as a hold (case F5). The apply's own
   postflight checks that the rule's text names none of those tables.
2. **Held is never more than the credit holds.** For every prepay credit, the sum held for orders is at most its
   balance. A deferred constraint trigger checks it at commit on every balance decrease and every new hold, and
   refuses `ORDER_DEPOSIT_HELD` (what the refusal says to whom: rule 14). Free prepay = balance − held. This one
   rule stops every spender without changing it: Apply Prepay (to any invoice, **the order's own included**),
   batch apply, edit, delete and **a refund**, whichever credit it draws on (rule 8). The check counts what other transactions committed, so it runs only in a READ
   COMMITTED transaction (rule 13). No row is written to make two holds collide: a write to a credit moves its
   `updated_at`, which statements read as later balance activity
   (`20270301180000_m9_refunds_and_returned_checks.sql:1178`).
3. **Nothing automatic moves held money.** This change puts no trigger on invoices or returns, and on orders only
   the one that keeps the customer (rule 12); the postflight checks this. Posting an invoice writes no entry and
   applies nothing (case F1). A closed or cancelled
   order keeps its hold, and the summary says so, until someone releases it (case F7).
4. **What an order can still hold** (the summary's `balance_cents`; the cap of take and move). While the order
   is open it is the **smaller of two readings** of what is still to collect for the order from its own customer,
   each less what is held, and not below zero. Zero once the order is closed, cancelled, voided or deleted. The
   figure is too high only where both readings are.

   `balance_cents = CASE WHEN open THEN GREATEST(0, LEAST(forward, backward)) ELSE 0 END`

   **Forward** (what is still to be billed, and what is billed and still owed), less held:

   | Part | Counted at | Read from |
   |---|---|---|
   | the customer's own share of goods not yet delivered | the order's price | each order line's `quantity_remaining`, in cents by `_allocated_cumulative_cents` (the proration deliveries are drafted with) |
   | their own share of goods of completed deliveries on no invoice | the order's price | `delivery_billing_remainders.order_rest_cents` (what Bill the rest would draft); a delivery billed outside CRX is left out |
   | less the standing discount those goods will get | the customer's percent today; none while the billing switch is off | `customers.standing_discount_pct` |
   | less goods already on the customer's own draft for a delivery that has not gone out (a quick delivery) | the order's price | that draft's product lines; the draft itself is counted below, at its total |
   | the customer's own draft and unposted invoices of the order | the invoice's total | `invoices.total_amount_cents` |
   | the customer's own posted and overdue invoices of the order | what they still owe | `invoices.balance_cents` |
   | less the order's credit memos to the customer not yet applied to an invoice | the unapplied part | `invoices.balance_cents` of the credit memo |

   **The customer's own share** is all of a line, unless the sale is split between payers. It is the invoice
   writers' own arithmetic (`_order_deposit_line_own_cents`): a Bill Split card or line shares through
   `_bill_split_line_shares`, the function the split invoices are drafted with; a line spread over fields by acres and
   then by each field's owners, each time with `calculate_billing_splits`, as
   `_create_split_invoices_from_order_provenance_impl_20260719` does it. The preflight stops the file if that writer's
   body is another one. The share is taken of the whole line and what the customer has been billed comes off it, so
   the cents an earlier invoice rounded away are not counted twice. The invoices of a split are voided together (`SPLIT_INVOICE_GROUP_VOID_REQUIRED`). Case F21 compares it with the invoices, to the cent.

   An own invoice is counted unless its delivery is `cancelled`, `voided` or deleted, because those goods are counted
   as not yet delivered. A quick delivery writes its draft while the delivery is scheduled and `quantity_remaining`
   is full (`20270430160000_quick_delivery_roles.sql:352`, `:358`, `:379`): the draft is counted and its units are taken
   out of the goods. A completed delivery with a posted,
   overdue or paid invoice, its own or an order-level one, is not voided or cancelled until that invoice is voided
   (`DELIVERY_HAS_POSTED_INVOICE`: `20261029160000_cap_order_invoices_at_delivered.sql:217`, trigger `:259`), so
   the units a void puts back in `quantity_remaining` are not also on such an invoice. An invoice that names no
   delivery is an order-level invoice (made for the order, not for one delivery). When it is saved its product units have been
   delivered, so they are not in `quantity_remaining`: `enforce_order_invoice_within_delivered`
   (`20261029160000_cap_order_invoices_at_delivered.sql:95`, triggers `:186`, `:190`) refuses units beyond those of
   completed deliveries (`ORDER_INVOICE_EXCEEDS_DELIVERED`; its one exemption is a quick delivery's own draft,
   which names its delivery: `20270409120000_bill_rest_minus_returns.sql:1196`). Deleted invoices,
   paid invoices and other payers' invoices add nothing to this reading.

   **Backward** (the order's value less what has come off it): order total (`orders.total_price`) − held − what
   the customer's own posted, overdue or paid invoices of the order no longer owe (`paid_other_cents`, by any
   route: a payment, prepay applied, a credit, an early-pay discount, a write-off) − the standing discounts on
   those invoices and on other payers' invoices of the order (their `standing_discount` lines) − the totals of the
   order's invoices billed to other payers (any status but voided or cancelled). This reading is at most order
   total − held, so `balance_cents` is too.

   Where each reading is off, and which way:

   | Shape of order | Forward | Backward | The limit |
   |---|---|---|---|
   | a price lowered on an invoice of delivered goods | right | too high by the cut | right |
   | a quick delivery not yet delivered, its draft's price changed or not | right (the draft at its total, its units once) | too high by a cut | right |
   | sales tax or freight on an invoice, not yet paid | higher by the tax and freight | does not count them | not above order total less held and paid: tax and freight are held for only inside that room |
   | sales tax or freight paid on an invoice | right | too low by the tax and freight paid | too low by that much |
   | a price raised on an invoice, paid | right | too low by the raise paid | too low by that much |
   | a standing discount on goods on no invoice yet | right (within a cent an invoice) | too high by it | right |
   | a return's credit memo issued and not yet applied to an invoice | right | does not count it | right |
   | goods on no invoice yet, split between payers (Bill Split, line shares, fields) | right (up to a cent low per other payer, line and delivery) | too high by other payers' share of them | right |
   | a price lowered later on goods not yet on an invoice | too high by the cut | too high by it | too high by it, until the invoice is saved |

   The tax and freight rows, the raised price and the last row are limits of this version. Where the limit is too high the
   extra is held money: it is shown on the order and can be released. An order with no lines has nothing in the
   forward reading and can hold nothing.

   Take and move lock the order row, the credits the order holds
   and the order's posted and overdue invoices (cases 40, 46) before they read the limit. The customer's standing
   discount cannot change in between either (case F22): the take's receipt writes the customer's row first, and the
   move locks that row last, without waiting for it. If someone else is saving the customer, the move is refused
   `ORDER_DEPOSIT_CUSTOMER_BUSY`, nothing is saved, and the same request sent again works. It must not wait: taking a
   credit memo off a paid invoice (unapply it, or void the invoice) locks the customer first and then credits and
   invoices the move already holds, and the two would wait for each other (case F23). For the same reason nothing
   after that lock waits for another transaction. Held money is shown and can be released.

   `order_total_cents`, `held_cents` and `paid_other_cents` keep their meaning. They add up to `balance_cents`
   only where the backward reading is the smaller one, no invoice of the order carries a standing discount and the
   order bills no other payer, so the screen shows the limit as its own figure. Proposed caption for "Still to collect": *"The
   most this order can still hold: what is still to bill and collect on it from this customer, and not more than
   the order's total less what is held and what its invoices have been paid."*

   One function holds the rule, `_order_deposit_summary`: the panel reads it through `get_order_deposit_summary`,
   `take_order_payment` holds at most its `balance_cents` and `move_prepay_to_order` refuses more than it
   (`ORDER_ALREADY_PAID`). The ledger's insert trigger does not read the order's limit (it enforces the release
   limit and, with the deferred check, that a credit holds no more than its balance). Proof: case F20, one table;
   every row asserts the figure is not below zero and not above order total − held.
5. **Take and move need an open order** (`order_open` = the order's state is `open`). A closed order takes no
   money, also while its posted invoice still owes: nothing here applies held money, so a new hold would only sit
   beside the unpaid invoice. Money for a posted invoice is recorded on the invoice with the existing payment and
   prepay tools. The refusal is one code for every state, `ORDER_NOT_OPEN: order <number> is <state> and cannot
   take a payment` (`closed`, `cancelled`, `voided`, `deleted`), and no receipt is written (cases 33, F9). An
   order with a delivery still to bill is `open` and takes a payment (case F9b). Release is allowed in every state.
6. **A check larger than what the order can still hold**: the order holds up to rule 4 and the rest of the check
   stays the customer's free prepay (`extra_to_prepay_cents`; cases 1, 30, 34).
7. **Release.** Active admin or Office; a reason is required; at most what that order holds on that credit
   (`RELEASE_MORE_THAN_HELD`). One `release` entry (`staff_released`, who, note) and one `financial_audit_log`
   row, by the same person and for the same reason (case F3). The credit does not change. The limit also lives
   in the table: the ledger's insert trigger, under the credit lock it already takes, refuses any release entry
   larger than what that order holds on that credit, whoever writes it (case F17). So do the person and the
   reason: a `staff_released` entry that names nobody with a profile, or gives no reason, is refused
   (`RELEASE_NEEDS_WHO_AND_WHY`), and that trigger writes the audit row, so every release by hand has exactly one,
   whoever writes it (case F17). The function checks first and
   tells its caller the amounts; the two automatic releases of rule 8 write what is gone, never more than is held
   (case 52).
8. **A hold ends without a person only when the money itself is gone and nobody chose it.** Exactly two events:
   - **a returned check** (`record_returned_check` on the credit or on its payment): the hold is released by what
     is no longer there (`check_returned`). A returned check takes the whole credit, so every order's hold on it
     is released (cases F6, F6b, F14, 12); were only part of a credit gone, the newest hold gives way first;
   - **a void of the payment that left the prepay** (`void_payment`): what was held on that prepay is released
     (`payment_voided`; cases 15, 15c).

   Each is dated the day it happens, so a closed month never changes, and each only lowers a hold to what the
   credit has. These are the only entries the system writes by itself. **A refund is a choice**, so it is a spend:
   a refund that would leave a credit with less than is held on it is refused `ORDER_DEPOSIT_HELD` and nothing
   changes, also when no credit was picked and the oldest-first draw reaches a held credit while other prepay is
   free. Release it on the order first, or pick another credit; a refund from the free credit, and a refund after
   a release by hand, pass (case F14). Every other way a hold ends is a release by hand (rule 7).
9. **Retry and repeat.** The three writers need an idempotency key; the same key and request returns the first
   answer. The same move or release under a new key (the same order and amount by anyone, for a release the same
   payment too, within 7 days) is refused `ORDER_DEPOSIT_DUPLICATE` until confirmed with the refusal's token
   (cases 36, 37). A check is refused twice by its number and amount, by the receipt writer (case 6). The same
   number already on this order at any other amount is asked about too (`ORDER_DEPOSIT_DUPLICATE`, saying what the
   order holds from it, case 53): after a lost answer and a reload the screen fills in a smaller amount. What was
   left over from a check recorded on the Payments page counts too. A check split into several credits is one check,
   at its whole amount (case 54a). A returned or deleted check does not count (a split one: returned from any of its
   credits, case 54c), and
   one save is never asked about by both rules. The number needs a letter or a digit (`CHECK_NUMBER_REQUIRED`,
   case 45), because the writer compares numbers by those.
10. **No early-pay behaviour here.** Whether a discount is earned is decided by the existing rule on the day
    prepay is applied to the invoice.
11. **Closed months.** Take, move and release write today's date and are refused in a closed month.
12. **An order with deposit history keeps its customer.** A change of `orders.customer_id` is refused
    (`ORDER_HAS_DEPOSITS`) once the order has any entry, held or fully released: release what is held and make a
    new order for the other customer. So the entries, the credit and the order always name one customer: a hold
    can always be released, and the summary, which is authorized by the order's customer, never shows one
    customer's payments to people who may read only another (case F8). An order with no entry moves as before
    (the existing rule still refuses once it has a delivery or an invoice). No function, merge tool or import in
    the repo writes that column; the only writer is an admin's direct update. The neighbours, unchanged: no app
    role can write `prepay_credits.customer_id`, and no function does; an order is soft-deleted only once it is
    cancelled (the existing rule), and then still shows its hold, which can be released; an order's row cannot
    be removed while entries name it (case F8b). A hold and a customer change wait for each other on the order's
    row, whoever writes the hold (the ledger's insert trigger takes that row for every hold), and the later one
    is refused: the change with `ORDER_HAS_DEPOSITS`; the hold with `ORDER_CHANGED` (take, move) or
    `ORDER_DEPOSIT_CUSTOMER_MISMATCH` (the ledger's own same-customer check) (case F12). Take and move also send the
    customer the screen showed (`p_shown_customer_id`): an order changed to another customer after the window opened
    is refused `ORDER_CHANGED` too (case 33d), and so is a call that leaves it out (case 54d). It only refuses; whose money it is comes from the order.
13. **Decided at READ COMMITTED, or not saved.** Every figure here is decided from what other transactions have
    committed, and row locks make the later of two see the earlier. That holds only in a READ COMMITTED
    transaction, which is what every app call is. A REPEATABLE READ or SERIALIZABLE transaction keeps the view
    it started with, so three choke points refuse it with `ORDER_DEPOSIT_NEEDS_READ_COMMITTED` (a serialization
    failure; nothing it wrote is saved):
    - **every entry of the ledger**, hold or release, from any path (the three functions, the two release
      triggers, a direct insert): the table's BEFORE INSERT trigger (cases 48, F11);
    - **every decrease of a prepay credit's balance**: the deferred check of rule 2 (case 49);
    - **every change of an order's customer**, with deposits or without, because such a transaction cannot see a
      hold made since it began: the trigger of rule 12 (case F10). No app call and no database function changes
      an order's customer; an admin's own edit runs READ COMMITTED.

    Everything else this change writes or checks, and why an older view gets nothing past it:

    | Written or checked | Why it is covered |
    |---|---|
    | The receipt of a check (prepay credit, payment, customer row; the existing writer, called by take) | the writer refuses it itself (`RECEIPT_NEEDS_READ_COMMITTED`); take then writes its hold through the ledger |
    | The audit row of a release (`financial_audit_log`) | written with the release entry, by the ledger's insert trigger, from the figure read under the locks; if the entry is refused there is no row (cases F11, F17) |
    | Saved retry answers (the idempotency helpers) | written after the entry in the same transaction; an older view that misses a saved answer runs as a new request and stops at the entry |
    | The repeat check (`ORDER_DEPOSIT_DUPLICATE`) | it guards an entry; the entry is refused |
    | The release on a returned check (statement trigger on `money_reversal_lines`) | a release it writes is an entry; if its older view sees no hold it writes none, and the balance decrease it follows is refused |
    | The release on a voided payment (trigger on `allocation_sets`) | the same: the void sets the credit to $0.00, a balance decrease |
    | The two reads and the summary | they write nothing; an older view reads the figures of its own start, as a report dated then would |
    | The apply's own marker table (`order_deposits_tx`) | exists only inside the apply's transaction |
14. **What a refusal says, and to whom.** `ORDER_DEPOSIT_HELD` is raised on paths open to people who may not read
    the customer's deposits (Apply Prepay admits any active sales rep). A caller who passes the summary's read
    rule (`_order_deposit_may_read`: admin, Office, a rep the customer's commission split names) is told each
    order and its amount, and what to do: `this prepay is held for order A ($700.00 held), order B ($300.00
    held); $0.00 would be left on the credit. Release it on the order first, or pick another credit.` Anyone else, a change with no signed-in user included, is refused the same with one
    sentence and no order number or amount: **`ORDER_DEPOSIT_HELD: Some of this prepay is held for orders. Ask
    the office.`** The right is decided once, before any detail is read (case F13). Every other message and
    answer that carries an order number, a customer, an amount, a check number or a note is reached only after
    the function's own role check (take, move, release: active admin or Office, who may read every customer) or
    the read rule itself (the two reads); `ORDER_NOT_FOUND` repeats only the id the caller sent;
    `ORDER_HAS_DEPOSITS`, `ORDER_DEPOSIT_CUSTOMER_MISMATCH` and `ORDER_DEPOSIT_NEEDS_READ_COMMITTED` carry none.
    The table's own `RELEASE_MORE_THAN_HELD` (rule 7) carries no order and no amount.

    **The same holds for rows.** Which order a deposit is for is written in one place, the ledger
    (`order_deposit_entries`), and read only through the two deposit reads. Every row this change writes into a
    table that existed before it, and who may read it (case F16 counts them for a rep outside the split, before
    and after a check, a move and a release: none carries the order's number, its id or either note):

    | Row | Written by | Carries | Who may read it |
    |---|---|---|---|
    | `order_deposit_entries` (new) | take, move, release, the two automatic releases | order, credit, amount, the clerk's note (`p_notes`) or the release reason | nobody directly (no grant to any API role); only through the two reads, under the read rule |
    | `prepay_credits`: the check's receipt | take, through the existing receipt writer | check number, amount, `bucket_label` = `Order deposit`, `notes` = `Check #… — Order deposit`. **No order.** | admin, Office and every sales rep (`prepay_credits_select`, unchanged) |
    | `customers.prepay_balance_cents` | the receipt writer | the customer's prepay total | admin, Office, sales reps (unchanged) |
    | `financial_audit_log`: `prepay_credit_created` | the receipt writer | check number, credit id, total. No order. | among signed-in users, admin only (`financial_audit_select`); the server key reads it, as it reads every table |
    | `activity_feed`: the receipt's line, and Record Anyway's | the existing billing-record trigger and the receipt writer | check number, amount, bucket count. No order. | admin, Office, sales reps, under the feed's own hide rule (unchanged) |
    | `financial_audit_log`: `order_updated` | release | order id and number, credit id, amounts, the reason | among signed-in users, admin only (`financial_audit_select`); the server key reads it, as it reads every table; no activity-feed line is made from it |
    | `idempotency_keys`: the saved answers of take, move and release, and the receipt's | all three, and the receipt writer | the answer the caller already got | no signed-in user (the table's only policy is `false`); replayed only to the same key and the same request, after the function's role check |

    `move_prepay_to_order` and `release_order_deposit` write nothing onto a prepay credit or a payment: no label,
    no note, no balance change. `take_order_payment`'s `p_notes` is kept on the hold entry only; the receipt
    writer takes no note, so nothing the clerk types reaches the credit. A repeat is recognised from the ledger
    (move, release) or from the receipts themselves (a check): no separate row is kept. A check recorded in the
    Prepayment Manager with a label a person typed is existing receipt behaviour and is not changed here: that
    label is read by everyone who reads prepay credits.

## What the functions answer

Signatures are unchanged from the earlier contract. Result keys:

- `get_order_deposit_summary(order)` and `order_summary` inside the three writers' answers:
  `order_id, order_number, order_total_cents, order_state, order_open, held_cents, paid_other_cents, balance_cents,
  free_prepay_cents, entries[]`. `paid_other_cents` is what the order's invoices billed to its own customer no
  longer owe by any route (money that was held, released and applied counts here). `balance_cents` is the smaller of two readings of
  what is still to collect, less what is held (rule 4); it is at most total − held − `paid_other_cents`.
  Entry reasons: `check_taken`, `prepay_moved` (holds); `staff_released`, `check_returned`, `payment_voided`
  (releases). `refunded` is gone: no refund releases a hold. Each entry: `date, kind (hold | release), reason, amount_cents,
  reference, note, prepay_credit_id, source_kind, payment_method, credit_amount_cents, still_held_cents`.
  **Removed with settlement:** `paid_cents`, `applied_cents`; per entry `invoice_number`, `invoice_id`,
  `deposit_cents`; entry kind `applied`; reasons `order_cancelled`, `order_closed`.
- `take_order_payment` → `receipt_credit_id, held_cents, extra_to_prepay_cents, order_summary` (the two amounts
  add up to the check). **Removed:** `applied_cents`.
- `move_prepay_to_order` → `moved_cents, order_summary`. `release_order_deposit` → `released_cents, order_summary`.
- `get_order_deposits_held(customer, as_of)` and `_order_deposits_held(customer, as_of)` → rows
  `(order_id uuid, order_number text, held_cents bigint)`; held is rule 1. The public one also returns
  `credits jsonb`, the same money by prepay credit (`[{credit_id, held_cents}]`, case 54b).

## Timing

- **Locks, in order.** The three writers: the caller's profile row (shared), today's month check, the customer's
  receipt lock, the order row, then credits by id (take: the ones this order holds; move and release: every
  credit of the customer), then (take and move) the order's posted and overdue invoices by id. Never a draft. Last,
  move takes the customer's row (shared) without waiting for it: `ORDER_DEPOSIT_CUSTOMER_BUSY`; take's receipt
  writes that row.
  Every new entry locks its credit row, so a balance change on that credit and a new hold never pass each other.
  Every new hold first locks its order's row (shared; take and move already hold it), so a change of the order's
  customer and a new hold never pass each other.
- **Two users on one order, or two moves on one credit.** Both wait at the customer's receipt lock; the second
  reads what the first held (cases 7, 47). In a transaction that keeps an older view, rule 13 refuses (48, 49,
  F10, F11).
- **A role change** of a user whose take, move or release is saving waits until it has saved (case 50).
- **Some pairs can stop each other** in the same instant, as before: a check taken on the order against an invoice of
  it being posted; a check or a move against an invoice of the order being unposted or voided, against a credit memo
  of the order being taken off an invoice of the same order, and against several prepay credits of the customer being
  applied in one batch. For a posting: it has the customer row (shared) and asks for the order row; take has the order row
  and its receipt writes the customer row. In each pair PostgreSQL rolls one back whole (`40P01`); nothing of it is saved and
  the same request sent again runs as new. The billing functions' lock orders are not changed here. Move and
  release write no customer row; move locks it, and never waits for it.
- An order with no deposit takes no new lock. Posting, cancelling, returning and voiding an invoice do no new work.

## Undo and history

A hold is undone only by a release entry. No row is ever edited or deleted. The summary lists each hold and
release with its date, reason, check number and note; a hold line says where the money came from as recorded when
it was held (`source_kind`, `payment_method`, `reference`, `credit_amount_cents`) and what is still held on that
credit for the order (`still_held_cents`; per credit, carried by its latest hold line, so the hold lines add up
to `held_cents`). A check taken on the wrong order or for the wrong amount: release, delete it in Prepayment
Manager, take it again (case 21). Existing rows need no conversion: the table is new and empty.

## Delivery

Compatible with the app already deployed: nothing calls the new functions until the screens ship, and no existing
function changes. Reverse script: `scripts/smoke/order-deposits-reverse.sql` (refuses while any entry exists).

## Proof

`scripts/smoke/prove-order-deposits-real-schema.mjs`, Docker, every migration replayed, test data only. Around the
cases: the apply changes nothing that already existed; the reverse script removes everything while no deposit
exists and refuses once one does; a second apply stops at its preflight; `smoke-order-deposits.sql` passes and
rolls back. Cases keep the numbers they had; the ones that proved automatic settlement are gone.

| Case | Proves |
|---|---|
| 1, 30, 34 | a check holds what the order can still hold; the rest is free prepay; money paid on its invoices by another route counts |
| F1 | posting an invoice of the order writes no entry, changes no held figure, pays nothing |
| F2, 5, 41 | held money is not applied anywhere, the order's own invoice included; the refusal names each order; release, then apply, works |
| F13 | the refusal names the order and amount to the customer's own rep; a rep outside the split and a change with no signed-in user get the plain sentence |
| F3, 21, 25, 37 | admin and Office release with a reason, one ledger row and one audit row; rep, driver, inactive refused; never more than held |
| F4, 42 | held as of a past day is the same before and after a later invoice void and a later payment void |
| F5 | a void of an invoice that prepay had paid by hand leaves held at exactly what was moved |
| F6, F6b, 15, 15c, 12 | a returned check and a voided payment release the hold by what is gone; a closed month is unchanged |
| F14 | a refund that would take held money is refused and changes nothing, also with no credit picked while other prepay is free; with the free credit picked, and after a release by hand, it passes; a returned check on a credit held for two orders releases both |
| F15 | an order that bills $400 to another payer holds $600 of its customer's $1,000 check; the other payer's payment is not shown on it |
| F16 | after a check, a move and a release, a rep outside the split finds the order's number, its id and both notes on no row of `prepay_credits`, `customers`, `financial_audit_log`, `activity_feed`, `idempotency_keys`; the receipt's label is `Order deposit`; the customer's own rep reads the order, the check and the note through the summary |
| F17 | the table refuses its owner's release of $900 with $500 held, one cent with nothing held, and $500 with no person, an unknown person, no reason or a blank one, and writes nothing; $200 by the owner and $300 by the app's own release each write one ledger row and one audit row in the same form; a returned check still releases its hold |
| F18 | $1,000 order, 10% standing discount: $600 delivered, billed $540, paid → can hold $360, the last $400 less its own 10% (a move of $360.01 refused, a $361 check holds $360); $200 paid → $700; no discount → $400 as before; all delivered and paid → closed, 0 |
| F19 | $400 of a $1,000 order's product billed to another payer at $360 after that payer's $40 standing discount: the order's customer can hold $600 |
| F20 | one table, each order $1,000, the figure not below zero and not above order total − held on every row: nothing delivered → $1,000; drafted → $1,000; draft saved at $24.00 → $976; that invoice paid $576 → $400 (backward alone: $424); 10% discount paid → $360; $200 of $600 paid, posted or overdue → $800; 16 gal on no invoice → $400; invoice voided → $1,000; tax and freight posted ($690.63) → $1,000 (forward alone: $1,090.63), paid → $309.37; Bill Split 60 / 40 with nothing, half or all delivered, and with its split invoices voided together → $600; all to another payer → $0; line shares 25 / 75 over the card → $250; with a 10% discount → $540; one field owned 60 / 40, before and half delivered → $600; two fields → $375; 10% discount, nothing delivered → $900; $600 paid and a $100 return credit not applied → $300, applied to another order's invoice → $400, applied to this one's → $900; return after payment → $400; quick delivery before delivery → $1,000 (forward alone: $2,000), delivered → $1,000, its draft cut to $960 before delivery → $960; voiding a delivery whose invoice is posted or paid → refused, and with the invoice voided first → $1,000; held in full → $0; cancelled, closed → $0. One cent more: a move is refused, a check holds only the limit. Office, the rep and the owner read the same |
| F21 | two lines that do not divide evenly, three payers: what the order can hold before delivery is, to the cent, what its customer's invoices then bill, for a Bill Split and for a field split (drafted when the last of it is delivered), and neither a part delivery of the field split nor drafting the invoices moves it |
| F22 | $1,000 orders, the standing discount going from 0 to 10% at the same moment: Use prepay is refused at once (`ORDER_DEPOSIT_CUSTOMER_BUSY`), with nothing written and no saved answer; the same request with the same key, sent again once the discount is saved, is saved once and counts it; a $1,000 check waits and holds $900; a discount that arrives second waits for the hold |
| F23 | a move stopped between the rows it locks and the customer's row, while an admin takes a credit memo off a paid invoice of the same customer: by voiding that invoice (which then needs the credit the move holds), and by unapplying the memo (which then needs an invoice the move holds). No deadlock: the void and the unapply finish, the move is refused `ORDER_DEPOSIT_CUSTOMER_BUSY` with nothing written, and saves when sent again |
| 52 | a returned check and a voided payment each wrote a release in the run, and no order holds less than nothing on any credit |
| F7, 33, F9, F9b | a closed and a cancelled order keep their hold until it is released; a closed order takes no check and no prepay, also while its invoice owes, and nothing is written; an order with a delivery still to bill takes one |
| F8, F8b, 25 | an order with any entry keeps its customer (moved before a deposit, refused while held and after a full release); a rep who cannot read the order's customer reads no summary; a deleted order's hold can be released |
| 6, 7, 8, 11, 36, 45 | one check one receipt; retry; move; roles and grants; repeat refusal; check number |
| 18, 40, 46, 47, 48, 49, 50 | races: move against apply, write-off, reversal, two moves, older-view transactions, role change |
| F10, F11 | REPEATABLE READ: a customer change that could not see a new hold, and a second release that could not see the first, are not saved (ledger and audit rows checked); no customer change is saved outside READ COMMITTED |
| F12 | READ COMMITTED: a hold and a customer change wait for each other and the later is refused, in both orders of arrival, through Use prepay and straight to the ledger |

## Not in this version

- Held money is not applied to an invoice by itself, and is not released when an order ends.
- A deposit counts toward an early-pay discount on the day it is applied, not the day the check was taken.
- A deposit is held against the products total only; tax and freight are paid separately.
- Cash, ACH or a back-dated payment is recorded on the Payments page and then moved onto the order.

## Open business decisions

- Release by Office as well as admin is the owner's decision for this version (24 Dec).
- The repeat check looks back 7 days and matches any person; the 7 days is this change's choice and one line.
- When the automatic version is built: who may trigger it, early pay, and what a closed order does with what is
  left. Each produced review findings in the earlier design; they are to be decided before that work starts.
