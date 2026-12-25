## 2026-12-24 — Create order from a booking: follow-ups after T1.2 (job-locked pass after expiry, refusal detail, picker timing, rollback)

**Severity:** MED (items 1-8, 10-13, 15, 19, 22 and 23); HIGH, in place before this change (item 9, its own file); LOW (items 14, 16-18, 20 and 21). **Area:** Quotes, bookings, Create order, Quotes list. **Status:** OPEN.
**Owner:** unassigned (items 1, 2, 3, 4, 8 and 9 need a business rule). **Tracked:** T1.2 (Track 1 quote to order), outside review rounds 3-5 (round 4 found no HIGH in the change on `2067c1ff4`, round 5 none in the later fix on `cb73b5c25`; every item below is a named deferral).

An order made from a booking bills the quote's saved price while the quote is in date; after its expiry date, an
order is refused until the quote is updated and re-sent when a line's price has moved or was saved and not sent.
Extra quantity at today's price bills the price the rep saw in the picker. Two exceptions, both named: a browser tab left open from
before the release sends no price with extra quantity, so that one order bills today's price at the moment it is
saved, as before T1.2; and item 9. The other items are about work being blocked, messages, and timing on the screen.

### Rules to decide

1. **MED — TOP FOLLOW-UP — After expiry, a pass with a scheduled spray job can be neither ordered nor re-priced.**
   An existing rule freezes prices on a pass that has a job that is not cancelled. T1.2's rule says that after the
   printed expiry date a moved price must be updated and re-sent before an order. On a pass with a job and a moved
   price the two rules block each other: the order is refused, and saving the new price is refused. Until decided:
   cancel the job, update and re-send the quote, then schedule the job again. A job that is already on a field load
   cannot be cancelled, so for such a pass there is no workaround until the rule is decided. The rule to decide: is a pass with a
   job exempt from the re-send rule (its price is already committed), or may its price be updated after expiry?
2. **MED — Convert whole booking is limited to admins on the screens only.** The Quote Builder and the Quotes list
   show it to admins only. The database still accepts a sales rep's request (it refuses field roles), as it did before T1.2, so a browser tab left
   open from before the release can still convert a whole booking, Maybe lines included.
3. **MED — After expiry, a raised price needs the "Grower agreed" tick before it can be saved and sent.** Both
   checks are existing rules. Together they mean the rep attests agreement before the grower has seen the new quote.
   Not a dead end. The rule to decide: no tick for a raise made by "Use today's prices" after expiry, keep it as
   "told by phone", or allow sending before agreement.
4. **MED — A spray job on a Just quoting pass.** Billing ties the job to its own pass; the stock rule ties a job to
   its pass only when the pass is Firm or Maybe, so a Firm pass of the same product can show its hold short until
   it is ordered. Nothing is billed twice.

### Checks and messages

5. **MED — An order linked to a quote directly is checked less strictly than Convert and Create order for very old
   quotes.** The direct check compares lines and prices; it does not also require that the last sent version is one
   of the trusted ones sent to the current customer, which the other two paths do.
6. **MED — A hand-set price below a list price that never moved is refused after expiry with a misleading message.**
   It says the price "is now" the list price. The refusal is by the rule; the wording should say the quote has
   expired and must be re-sent.
7. **MED — After expiry, one moved price anywhere on the quote blocks every order from it.** By the whole-quote
   re-send rule, a moved price on another product's Just quoting line stops an order for an unchanged Firm product
   until the quote is re-sent.
8. **MED — A line with thousandths left cannot be drawn to exactly zero.** An existing rule limits a draw quantity
   to two decimals. When a delivery leaves 0.875 on a line, the picker offers 0.87 and 0.005 stays on the booking.
   The rule to decide: let a draw equal a line's exact remainder, or stop deliveries leaving thousandths.
9. **HIGH, in place before T1.2 — A quote is recorded as sent before its email reaches the grower.** See
    `2026-12-24-quote-recorded-sent-before-email.md` (the order of steps was in place before T1.2).

### Timing on the screen

10. **MED — The "email did not go" message can be missed or cleared wrongly.** It decides whether a new version was
    recorded by counting versions, so a very late save, or a colleague sending at the same moment, can hide it or
    show it for the wrong attempt. An older email's remembered success can also clear the message for a newer
    version that was never emailed.
11. **MED — A slow load from one quote's picker can land in another quote's picker.** Opening a second quote's
    Create order while the first one's prices are still loading can replace or close the second picker.
12. **MED — A request still running when the picker is closed is not retired.** After Cancel, a late answer can still
    open the new order, or put a refusal into the closed window where the rep does not see it.
13. **MED — "Use today's prices" still loading while Preview and send is opened.** The send uses the saved prices;
    the editor can then show the fresh prices as applied. Check the prices in Preview and send before sending.
14. **LOW — Extra quantity at today's price: the compare and a catalog change in the same instant.** The order
    bills exactly the price the rep saw. Round 5 of the outside review read the save as already taking its turn
    with a catalog change when it also writes a booked line for that product. Not re-proven for every case.
15. **MED — Rolling the app back while an order's answer is still unknown.** The older app does not understand the
    saved retry for an order with extra quantity at today's price and drops it, so the rep is not told the order was
    already made. Roll the app back before the database, and check the booking's orders after a rollback.

### Low

16. **LOW — Bookings with more than 1,000 different products.** The picker's lines are read in pages; today's
    prices are read in one request, so beyond 1,000 products some could stay stale.
17. **LOW — A quantity of fourteen digits or more.** The picker previews the typed decimal and sends a rounded
    number. No real order is that size; the input should refuse it.
18. **LOW — The rollback script checks function bodies and the trigger, not grants or settings.** If a later
    migration changes only who may run one of these functions, the rollback would not notice.

### From round 5 (the refusal detail fix)

19. **MED, in place before the fix — The plain refusal still says the quote is waiting for a re-send.** A login that
    cannot read the quote learns that much from being refused by this rule.
20. **LOW — "No login" is recognised by a missing user id.** It should be recognised by the caller's role. Every
    normal login carries a user id.
21. **LOW — The committed proof covers driver, applicator, admin and sales rep.** Office, inactive staff and a login
    with no profile were run by a separate reader on its own database (all got the plain sentence); they are not in
    the committed proof yet.

### From the pre-staging review (the lock and the version check)

22. **MED, in place before this change and wider than it — These rules cover signed-in paths, not a server key
    writing the quote tables directly.** The order check waits for a quote save, and every new quote version is
    checked against today's prices, whoever inserts it. Signed-in users cannot write quote lines, sections or
    versions directly at all. Direct writes with the server key to the quote tables, versions included, are
    outside these rules by the repo's registered invariant (`quote-versions-rpc-owned`: the server key keeps full
    write access, as on every table); no such process exists in the app today. Closing it would be a decision
    about that invariant, not part of this change.
23. **MED, in place before this change — A second tab can draw the same quantities again.** A second tab opened
    after an unanswered save can draw the same quantities again while quantity remains on the booking. The
    database treats it as a second ordinary draw (a tab opened BEFORE the first save landed is refused as out of
    date; one tab keeps its retry for 24 hours). Same on staging before this change; the banner link was already
    there under its old label.
