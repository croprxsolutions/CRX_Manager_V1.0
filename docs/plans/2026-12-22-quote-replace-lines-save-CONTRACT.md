# Contract: replacing a product's lines on a saved quote saves in one go

Date: 2026-12-22. Read at staging `933a37a6f8`. Part B of the 2026-12-20 incident; Part A ($0-cost products) is PR #4341.
Trigger: Mason removed a line from a live quote and could not save: `QUOTE_ITEM_AMBIGUOUS_COST`; reloading did not
clear it. Mason, 2026-12-22: "yes start the ambiguos cost quote fix now".

## Facts (with source)

- F1. `save_quote` (body `_save_quote_below_cost_impl_20260810`, newest in `20270426170000_quote_sales_rep.sql`)
  deletes and re-inserts every line. A line sent with its saved id and same product keeps id and quote-time cost.
- F2. For lines sent without a usable id it looks for "candidates": saved lines of that product no sent line names.
  0 candidates: new line, new id, today's cost. 1 unnamed line and same-cost candidates: it inherits a candidate's id
  and cost. **Refused:** (a) 2+ unnamed lines and 1+ candidate; (b) 1 unnamed line and candidates at different costs.
- F3. The refusal exists so nobody can lower a recorded cost (and raise profit and commission) by leaving ids out
  after the catalog cost dropped (comment in the function, "SNAPSHOT product fallback").
- F4. The quote screen names every saved line it still has, and sends `section_ids_v1: true`. So deleting (or
  switching away) a saved line of product X and adding two new X lines hits (a); deleting two X lines with different
  costs and adding one hits (b). A reload cannot help: new lines have no id to give.
- F5. The same edit in two saves (remove, save, add, save) works today; the new lines take today's cost.
- F6. Live (read-only, 2026-12-22): function md5 `3986fb51…` equals the repo; 7 quotes repeat a product, 0 of them
  at different costs, 0 lines without a recorded cost. The only foreign key to a quote line is
  `order_items.quote_item_id`, checked at commit.
- F7. Other `save_quote` caller: `BulkQuoteImport`, new quotes only (no saved lines, so no candidates).

## Behavior

Smallest change: one branch of one function. No new parameter, table, column, flag, grant or screen change.

When F2 (a) or (b) applies, and the save carries `section_ids_v1`, and every competing unnamed line was sent with **no**
id, and no candidate is linked from an order line:

- "no id" means missing, null or blank. Then each unnamed line is saved as a **new line** (new id), not as a continuation of a removed one;
- its recorded cost is the **higher** of today's catalog cost and the highest recorded cost among the candidates
  (M1). Every competing line of the product gets the same cost, so payload order does not matter;
- the removed lines are gone, exactly as when staff remove them.

Everything else keeps today's outcome:
- no marker (an old screen or a direct call): refused, same text. There "reload" is true advice.
- an unnamed line that carried an id which is not that product's line on this quote: refused, same text.
- a candidate already drawn to an order (any `order_items` row naming it): refused under the same code with a message
  that names the product and says to keep that line and change it. (Removing it would fail at commit on the foreign key.)
- 0 candidates, or 1 unnamed line with same-cost candidates: as today.

The marker is not a security control: a caller who sets it and leaves ids out can only raise a recorded cost or leave
it equal, never lower it. Who may save, row lock, `row_version_expected`, idempotency key and fingerprint are unchanged.

## State and failure

- **Same as two saves.** Apart from cost, the result must equal F5's two-save result: same sent-price rules (a new line
  on a sent quote takes today's price; the quote must be sent again before Accept), drawn-quantity guard, live-job
  section lock (`SECTION_HAS_JOB_LOCKED`), holds, below-cost approval (judged on today's cost, as for every quote line).
- Cost reading: one read of `products.current_cost` per replaced product, under a share lock on it; the value read is the value stored. A product with
  no catalog cost is refused `COST_BASIS_REQUIRED` by the existing below-cost check, as an untouched line of it is
  today. With no cost above zero anywhere the line goes to the stamping trigger. Works before and after #4341.
- Existing rows: none change. The reply's `item_ids` map gives the screen the new ids, so the next save names them.
- Retry: the stored receipt replays the same ids. Stale page: `QUOTE_STALE_WRITE` as today, checked first.
- Undo of a mistaken replacement: as for any removed line (restore a sent version, or re-enter it).
- Rollback: re-emit the prior body (reverse script); lines already saved stay valid.

## Delivery

One PR to `staging`: migration, reverse script, proof, docs, and one small display fix that does not depend on the
database change: after an auto-save the quote page re-reads the recorded costs for an admin, as it already does after
Save (Sol round 2, 2026-12-22). Compatible with the deployed app.
Quote save is Taha's lane: waits for his Approve. Live apply only on Mason's explicit yes.

## Proof cases (local migrated database, signed in as a rep; never production data)

1. Red first: remove saved X, add two new X -> refused before the migration; after it, saves with two new ids.
2. Costs: recorded $10, today $8 -> both new lines $10. Recorded $10, today $12 -> both $12. Profit, line and quote
   totals follow the stored cost.
3. Removed X at $6 and at $8, one new X, today $5 -> $8 (case b). Payload order reversed -> same result.
4. A kept, named X line keeps its id and cost while another X is removed and two are added.
5. Equivalence: with catalog cost equal to the recorded cost and nothing drawn, one save and the two-save route give identical lines, totals, holds,
   price-change rows and status (ids and timestamps aside), for a draft and for a sent quote; both refuse Accept until resent.
6. No marker -> refused as today. A foreign or wrong-product id among the lines -> refused as today.
7. A candidate drawn to an order -> refused with the new message; nothing changed. Removed line in a live-job section
   -> `SECTION_HAS_JOB_LOCKED`.
8. Below-cost approval is unchanged: at a price under today's cost it is asked, for a replaced line as for an untouched
   one, and with a reason it saves; between today's cost and the recorded cost neither is asked (found while proving:
   the existing check judges quote lines on today's cost, not the recorded one).
9. Same key replays the same ids; the next save, naming the new ids, keeps their costs.
10. Every registered smoke chain covering `save_quote` that passes before passes after.
11. Downstream: the replaced quote converts to an order whose line costs and commission profit equal the stored costs.

12. Another rep replacing lines on this rep's sent quote -> `QUOTE_PRICE_ONLY_FOR_OTHER_REPS`, nothing changed.
13. With #4341's migration also applied: the same cases pass, and a no-cost item's lines can be replaced at $0.

14. The same product id in another spelling (capitals, braces) -> the recorded cost still applies, for two new lines
    and for one. Before this change the single-line case took today's cost (database review, 2026-12-22).

15. An admin's cost rise that is committing while the save runs -> the save waits for it and the new cost counts
    (database review, 2026-12-22; the line insert already took this lock on the product, only later).

## Decisions

- M1 (Mason, 2026-12-22): replacement lines record **the higher of the removed line's cost and today's cost** (example
  shown to him: $10 then, $8 now -> $10; $12 now -> $12). Declined: today's cost.

## Cold challenge (gpt-6.3-astra high, 2026-12-22, 41 findings) and how each was settled

- Corrected in the build: "no id" means missing, null or blank (2); a product's lines qualify or are refused as a group
  (3); product ids are compared in one spelling (5); replacement lines skip the old inheritance step entirely (4); the cost is worked out once per product per save
  and reused (13, 14: only a product with no cost above zero anywhere reaches the stamping trigger).
- Clarified: the unusable-id refusal applies only where today's code already refuses (6). The guarantee is a floor on
  each replacement line's **unit cost**, not a promise about total profit: a kept line can still be enlarged, two
  saves still take today's cost, and splitting a quantity can round by a cent (10, 11). With several removed lines the
  highest cost is used, not an average (9); live has no quote with mixed costs. One new line after same-cost removals
  still inherits the old cost, as today (12). A typed price on a line stays, as today (24). Two saves can be refused
  by the drawn-quantity guard where one is not, since only the final lines are checked (27). Undo is manual (36).
- Disproved by evidence: (1) the live refusal was the "more than one line" text, which the server raises only when a
  saved line is unclaimed and two or more unnamed lines came in; the request shrank by one line when water was removed.
  (19) the public `save_quote` compares line ids for a non-owner rep and refuses `QUOTE_PRICE_ONLY_FOR_OTHER_REPS`.
  (20) `anon` and `authenticated` hold no write grant on `quote_items` (live). (25) `_assert_quote_prices_as_sent`
  accepts only line ids that were sent. (30) convert and draw-down lock the quote row first, as the save does.
  (35) `section_id` is NOT NULL and 0 live lines sit outside their quote's sections.
  (17) costs are shown to admins only, and the screen re-reads them by the returned ids after a save (an auto-save did not; fixed here).
- Proof cases added or narrowed: 5, 6, 7, 9, 10, 12, 13 below.
- Not changed here (same today, any save): 7, 16, 21, 22, 26, 28, 29.
