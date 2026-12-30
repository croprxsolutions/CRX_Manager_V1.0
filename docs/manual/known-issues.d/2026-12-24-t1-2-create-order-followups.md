## 2026-12-24 — Create order from a booking: follow-ups after T1.2 (job-locked pass after expiry, refusal detail, picker timing, rollback)

**Severity:** MED (items 1-6, 8, 10-13, 15, 19, 22, 23, 26, 28, 29, 32-34); HIGH, in place before this change (item 9, its own file); LOW (items 7, 14, 16-18, 20, 21, 25, 27, 30, 31 and 35). **Area:** Quotes, bookings, Create order, Quotes list. **Status:** OPEN.
**Owner:** unassigned (items 1, 2, 3, 4, 8, 9 and 28 need a business rule; 28 is accepted for now, see the item). **Tracked:** T1.2 (Track 1 quote to order), outside review rounds 3-5 (round 4 found no HIGH in the change on `2067c1ff4`, round 5 none in the later fix on `cb73b5c25`; items 1 and 7 were rewritten on 2026-12-25 for the rule decided that day; every item below is a named deferral).

An order made from a booking bills the quote's saved price while the quote is in date; after its expiry date, an
order is refused until the quote is updated and re-sent when a line it takes has a moved price or a price saved
and not sent. Firm lines, and lines on a pass with a scheduled job, keep the price last sent for the quantity last sent.
Extra quantity at today's price bills the price the rep saw in the picker. Two exceptions, both named: a browser tab left open from
before the release sends no price with extra quantity, so that one order bills today's price at the moment it is
saved, as before T1.2; and item 9. The other items are about work being blocked, messages, and timing on the screen.

### Rules to decide

1. **MED — To confirm: what counts as the quantity sent.** Decided 2026-12-25: after expiry a Firm pass, and a pass
   whose job was scheduled by the expiry date, keep their price with no re-send. Decided 2026-12-28: a job scheduled, or
   a pass marked Firm, after that date does not keep it; Schedule job now asks for a re-send as Create order does.
   Decided 2026-12-29: the kept price is for the quantity last sent; more takes today's price. To confirm: the same for a
   line raised in date and never sent again, and for a pass with a scheduled job (both built that way). A pass that
   already has a job is locked: it cannot be re-priced until the job is cancelled, and a job on a field load cannot be.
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

28. **MED — A Firm line sent again after expiry, then raised, goes at the old price in full.** Example: 10 were sent at
   $12 and the quote's prices ended. The quote is sent again, so it has a new expiry date. The line is then raised to
   100. Until the new date all 100 are ordered at $12, not only the 10, because the booking is in date again and the
   price rule does not run. The same for a job: with part of a line already ordered, a job after such a send takes the
   whole line at the quoted price. **Taha accepted this for T1.2 (2026-12-29); Mason is asked after the release.** The
   question: should the quantity first sent still limit the old price after the quote is sent again?
29. **MED — A line raised in date on a pass with a job holds up the whole quote after expiry.** The pass is locked, so
   the line cannot be set back and the quote cannot be sent again. The message says to put the rest on a new
   quote, or to cancel the job; on a pass that was not Firm by the expiry date that ends the kept price, and it says so.
   While the job stays, what remains of the quantity sent cannot be ordered at its price. A completed job cannot be cancelled, so there only the new quote is left, also for what remains
   of the quantity sent. Lines on other passes that keep their price can still be ordered.
30. **LOW — The picker does not say in advance that a line is over the quantity sent.** It shows the whole line at the
   quoted price; the database refuses when the order is made, and the picker then shows what to do.
31. **LOW — The check on an order line reads the booked line's quantity, not the order line's own.** Create order never
   writes more than is left on the booked line. No screen writes these rows directly.
32. **MED — A job that is already scheduled is changed on the job itself.** Its lines, quantities and prices are its own,
   so a quantity raised there after the quote's expiry date is not asked about the quote. As before this change.
33. **MED — A job takes a pass's whole lines, also when part is already ordered.** After expiry the quantity already
   ordered counts, so when the total would be over the quantity sent, the message says to lower the line or use a new pass. In date it goes
   as before.
34. **MED — A price refusal can cover the Not saved box on a phone when it came while that box was up.** It is always
   shown, because it is the newest answer. Until it is closed with its X, it also stays over the box when a later save
   is refused. Nothing wrong is saved. A refusal that was there first gives way to the box and comes back after it.
35. **LOW — A price refusal can be cleared by another quote's late answer.** Mark quote A as presented, open quote B
   and have a job refused there: when A's late "was marked as presented" arrives, it takes the place of B's refusal.
   Other success messages already do the same. Trying the job again shows the refusal again.

### Checks and messages

5. **MED — An order linked to a quote directly is checked less strictly than Convert and Create order for very old
   quotes.** The direct check compares lines and prices; it does not also require that the last sent version is one
   of the trusted ones sent to the current customer, which the other two paths do.
6. **MED — A hand-set price below a list price that never moved is refused after expiry with a misleading message.**
   It says the price "is now" the list price. The refusal is by the rule; the wording should say the quote has
   expired and must be re-sent. Schedule job asks the same. The rule to decide: does a hand-set price end with the quote
   when the list price has not moved? Today it does, for orders and jobs; a Firm line is not affected.
7. **LOW — A Create order screen left open past midnight on the expiry date.** Which lines keep their price is read
   when the screen opens, so a Firm line is then shown as needing a re-send. Opening the screen again clears it.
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

### From the review of the kept-price rule (2026-12-25)

24. **Closed 2026-12-29.** Only Create order marks an order as a booking order.
25. **LOW — Sent versions from before this change do not record which pass a line was on.** For those, the pass must
    still have its name and place. So a Firm pass renamed since loses its kept price (send again, or name it back),
    and where two passes had the same name and place, a line moved between them can count as kept at the price it was
    sent at. The next send clears both.
26. **MED — A Firm price changed while the quote was in date, saved and not sent again, is not kept after expiry.** In
    date such an order needs no re-send (2026-10-27). After the date the line counts as not sent at that price, so it
    waits for a send, and if nothing was ordered the nightly job closes the booking and frees its stock, as it does
    today. The rule to decide: does a price change recorded in date also keep after expiry?
27. **LOW — Going back to an earlier version clears the levels of the passes.** The passes are made again with no level,
    so nothing is kept until they are marked Firm and the quote is sent before its date.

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
