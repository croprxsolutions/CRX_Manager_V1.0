# Who may change a blend ticket: behavior contract (2026-12-22, #3419)

## Decisions (Mason, 2026-12-22)

1. A blend ticket belongs to the sales rep who entered it. If the ticket names a salesperson, it belongs to that person instead. A ticket an admin entered with no salesperson is open to every sales rep. Every rep still sees every ticket. Admins can always do everything. If the owner is out, an admin steps in.
2. The rule covers every way to change a ticket, deleting it included.
3. Whether the person who entered a ticket counts as an admin is read from their role today. If a rep becomes an admin, their old tickets open to every rep; if an admin becomes a rep, their old tickets become theirs alone, plus admins.

Earlier decisions kept: an admin can do what they do today; undoing an approval and undoing a filing stay admin-only; filing on the batch path needs both the Jobs and the Blend Tickets pages (2026-11-30).

## The rule in one place

"May change this ticket" means the signed-in person is active and is one of:

- an admin;
- a sales rep whose Blend Tickets page is on, and one of:
  - the ticket's salesperson is that rep;
  - the ticket has no salesperson and that rep entered it (`uploaded_by`);
  - the ticket has no salesperson and was entered by someone whose role is admin now, switched off or not (`uploaded_by` is always filled and always points at a profile).

A ticket entered by someone who used to be a rep and is now a non-admin role, or a rep who is switched off, belongs to that person, so only an admin can change it. If that person becomes an admin, the ticket is open.

The rule reads `uploaded_by`, `salesman_id`, and the profiles table. It never trusts anything the screen sends.

## Where it applies

| Action | Database path | Rule |
|---|---|---|
| Approve, reject (one or many) | `batch_approve_blend_tickets`, `batch_reject_blend_tickets` | page, then owner of every ticket in the request |
| Save Changes | `save_blend_ticket` | page, then owner |
| Save Fields | `save_blend_ticket_fields` | page, then owner |
| File application record | `create_application_record_from_blend_ticket` | page, then owner, on both paths; the Jobs page rule for batch jobs stays |
| Pick a quoted price | `set_blend_ticket_product_quote_price` | page, then owner |
| Billing status | `update_blend_ticket_billing_status` (no screen calls it) | page, then owner |
| Delete, and any direct table change | row security on `blend_tickets`, `blend_ticket_products`, `blend_ticket_fields`; a trigger on the last two asks again once the ticket is locked | the same rule |
| Add, replace or delete a stored photo | storage rules on the `blend-ticket-images` bucket | only an admin once the ticket exists; before that, as today (Mason, 2026-12-22, after the fourth database review; it replaces his earlier "owner or admin" answer) |

Only admins can change `uploaded_by` once a ticket exists. A salesperson can already only go from blank to the rep doing it.

Not changed: creating a ticket, reading tickets, billing a ticket (`create_invoice_from_blend_ticket`), undo approval, undo filing, ticket reading by OCR (turned off live), reading stored photos, and uploading photos for a ticket that does not exist yet. No existing row changes. Invoice voids and other server steps that update a ticket's payment status keep working whoever's ticket it is, because they run as the database owner and never pass through row security.

## Order of checks and retries

1. Key present, signed in, actor matches, active admin or rep, Blend Tickets page on. These run before any saved receipt is returned, so a person whose access was removed gets no saved answer either.
2. The existing receipt lookup. A repeat of a finished request returns its saved result, and does not ask about the owner again: nothing more is written. Price pick keeps its present order (owner before receipt).
3. For new work: lock the tickets, lowest id first, then check role, page and owner again in a later statement, so a change that landed while the request waited counts.
4. The existing body, unchanged. The five functions that pass ticket ids on to it (all but filing and price pick, which work from the ticket they locked) then ask about the owner once more, so a ticket that did not exist at the first check is refused too and the whole request is undone.

Filing keeps its lock order (job, then ticket) and checks the owner after both locks, before choosing the batch or at-completion path. So a refusal happens before any stock is touched.

A batch approve or reject that includes any ticket the rep may not change is refused as a whole and changes nothing. A ticket id that does not exist is skipped, as today.

## Messages

- Not the owner: `SALESMAN_SCOPE_DENIED: this blend ticket belongs to another sales rep`. The app shows "This blend ticket belongs to another sales rep, so nothing was changed. Only they or an admin can change it". The code is the one the batch path and price pick already use, so the app deployed today shows its general wording for it until the new screens are live.
- Page off: `PAGE_ACCESS_DENIED: blend-tickets`, which the app already words.
- A direct delete of a ticket the rep may not change affects no row; the list screen reports how many were deleted and, for a rep, who can delete the rest.

## Screens

`src/lib/myRecords.ts` gets a mirror of the owner rule, a view aid only.

- List: Approve, Reject and Delete are offered only for selected tickets the rep may change. If the selection includes others, Delete is disabled and a line says why; Approve and Reject count only the rep's own.
- Detail: when billing finds two matching quoted prices, a rep who may not change the ticket is told so instead of being offered the price picker.
- Detail: another rep's ticket opens view-only with a plain note naming the owner ("another sales rep" if the name cannot be loaded). Save, Save Fields, Approve, Reject and Create App Record are disabled. The invoice card is not changed.
- If the role of the person who entered a ticket cannot be loaded, the screen does not guess: it leaves the buttons on and the database decides. A ticket that names another salesperson is view-only either way.

## Delivery and undo

One PR. The screens only hide actions, using columns they already load, so either half works without the other: the old screens on the new database show the refusal, and the new screens on the old database hide actions that would have worked. Migration first at release, as usual.

Undo: `scripts/smoke/blend-ticket-owner-reverse.sql` puts back the seven earlier bodies and the earlier policies and drops the added helpers and triggers. No row is touched either way.

## Proof cases

Real database built from the baseline plus every migration, each call as the signed-in `authenticated` role.

- P1. When the owner, an admin, or any rep on an admin-entered ticket runs each action, then it succeeds and writes the same rows as before the change.
- P2. When another rep runs each action, on a ticket entered by a rep and on one naming a salesperson, then it is refused, and every table is unchanged, stock included, on both filing paths.
- P3. When the rep's Blend Tickets page is off, then every action on their own ticket is refused, including a repeat of a finished request. An admin with the page listed as off is not affected.
- P4. When a finished request is repeated with the same key, then the same result returns and nothing more is written, also when the ticket has since gained another salesperson (except price pick, which refuses).
- P5. When a batch holds one own and one foreign ticket, then nothing is approved or rejected. When a foreign ticket is saved after the first check, then the request is still refused and nothing changes.
- P6. When the salesperson changes, or the page is turned off, while a request waits for the ticket, then the request is refused.
- P7. When a rep changes a foreign ticket, its products or its fields directly, or moves a line onto a foreign ticket, then no row changes or it is refused; on their own ticket it works. Reading is unchanged for every role.
- P8. When a rep tries to change who entered a ticket, then it is refused. An admin can.
- P9. When an invoice is voided, then its ticket still goes back to unbilled, whoever entered it. Only an admin can void, and the ticket step runs as the database owner.
- P10. Driver, applicator, office and a switched-off rep are refused as before. Signed-out callers cannot run the functions.
- P11. Reverse, then apply again: bodies, grants and policies match exactly both ways.
- P12. Two overlapping batch approvals in opposite order do not deadlock.
- P13. Screens: another rep's ticket is view-only with the note; own and admin-entered tickets are as before; the list counts only changeable tickets.
- P14. When a photo of an existing ticket is added, replaced, deleted or moved, then only an admin succeeds, whoever's ticket it is, deleted tickets included. Before the ticket exists, uploads and their clean-up work as today; a photo change that started before the ticket was saved counts as before it. Reading photos is unchanged.

## Cold challenge (Astra, high effort, 2026-12-22)

One challenge, 57 findings. Each is corrected here, answered with evidence, or decided by Mason:

- **Decided by Mason:** role read today or at entry time (decision 3).
- **Corrected above:** the "nobody on record" case is removed because the column is never empty; a switched-off admin still counts as an admin; the price picker tells the rep up front.
- **Separate read policies:** products and fields had one policy for reading and writing, so narrowing it alone would have hidden lines. Reading now has its own policy, unchanged in who it covers. Both directions of moving a line between tickets are proved.
- **Stated limits:** delete is the existing soft delete; no hard delete or direct insert is opened. A whole batch is refused when it holds any foreign ticket, whatever its state. The decision point is the check made while the ticket is locked; a page or role change after that applies to the next request. A direct change to a product or field row locks its ticket and is checked again there, so an ownership or page change that lands during the wait counts.
- **Billing is the one exception.** `create_invoice_from_blend_ticket` keeps its own salesperson rule.
- **Undo restores the earlier rules**, so the owner check stops applying if the reverse file is used.
- **Left as they are:** earlier retry-key behavior, including that the same tickets in another order count as another request.

## Open business decisions

None.
