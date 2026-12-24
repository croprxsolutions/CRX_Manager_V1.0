## 2026-12-24 — Create order from a booking: follow-ups after T1.2 (job-locked pass after expiry, refusal detail, picker timing, rollback)

**Severity:** MED (items 1-9 and 11-16); HIGH, in place before this change (item 10, its own file); LOW (items 17-19). **Area:** Quotes, bookings, Create order, Quotes list. **Status:** OPEN.
**Owner:** unassigned (items 1, 3, 9 and 10 need a business rule). **Tracked:** T1.2 (Track 1 quote to order), outside review rounds 3-4 (round 4 found no HIGH in the change on `2067c1ff4`; every item below is a named deferral).

What is billed on an order made from a booking is what was saved and sent on the quote, and extra quantity at
today's price bills the price the rep saw in the picker. None of the items below changes that. They are about work
being blocked, messages, and timing on the screen.

### Rules to decide

1. **MED — TOP FOLLOW-UP — After expiry, a pass with a scheduled spray job can be neither ordered nor re-priced.**
   An existing rule freezes prices on a pass that has a job that is not cancelled. T1.2's rule says that after the
   printed expiry date a moved price must be updated and re-sent before an order. On a pass with a job and a moved
   price the two rules block each other: the order is refused, and saving the new price is refused. Until decided:
   cancel the job, update and re-send the quote, then schedule the job again. The rule to decide: is a pass with a
   job exempt from the re-send rule (its price is already committed), or may its price be updated after expiry?
2. **MED — Convert whole booking has no role check in the database.** The Quote Builder and the Quotes list show it
   to admins only. The database still accepts a sales rep's request, as it did before T1.2, so a browser tab left
   open from before the release can still convert a whole booking, Maybe lines included.
3. **MED — After expiry, a raised price needs the "Grower agreed" tick before it can be saved and sent.** Both
   checks are existing rules. Together they mean the rep attests agreement before the grower has seen the new quote.
   Not a dead end. The rule to decide: no tick for a raise made by "Use today's prices" after expiry, keep it as
   "told by phone", or allow sending before agreement.
4. **MED — A spray job on a Just quoting pass.** Billing ties the job to its own pass; the stock rule ties a job to
   its pass only when the pass is Firm or Maybe, so a Firm pass of the same product can show its hold short until
   it is ordered. Nothing is billed twice.

### Checks and messages

5. **MED — The after-expiry refusal should give its price details only to people who can read the quote.** The
   refusal message names the product and both prices. It should carry that detail only for roles that already see
   quote prices, and a plain "ask the office" line for everyone else.
6. **MED — An order linked to a quote directly is checked less strictly than Convert and Create order for very old
   quotes.** The direct check compares lines and prices; it does not also require that the last sent version is one
   of the trusted ones sent to the current customer, which the other two paths do.
7. **MED — A hand-set price below a list price that never moved is refused after expiry with a misleading message.**
   It says the price "is now" the list price. The refusal is by the rule; the wording should say the quote has
   expired and must be re-sent.
8. **MED — After expiry, one moved price anywhere on the quote blocks every order from it.** By the whole-quote
   re-send rule, a moved price on another product's Just quoting line stops an order for an unchanged Firm product
   until the quote is re-sent.
9. **MED — A line with thousandths left cannot be drawn to exactly zero.** An existing rule limits a draw quantity
   to two decimals. When a delivery leaves 0.875 on a line, the picker offers 0.87 and 0.005 stays on the booking.
   The rule to decide: let a draw equal a line's exact remainder, or stop deliveries leaving thousandths.
10. **HIGH, in place before T1.2 — A quote is recorded as sent before its email reaches the grower.** See
    `2026-12-24-quote-recorded-sent-before-email.md` (the order of steps was in place before T1.2).

### Timing on the screen

11. **MED — The "email did not go" message can be missed or cleared wrongly.** It decides whether a new version was
    recorded by counting versions, so a very late save, or a colleague sending at the same moment, can hide it or
    show it for the wrong attempt. An older email's remembered success can also clear the message for a newer
    version that was never emailed.
12. **MED — A slow load from one quote's picker can land in another quote's picker.** Opening a second quote's
    Create order while the first one's prices are still loading can replace or close the second picker.
13. **MED — A request still running when the picker is closed is not retired.** After Cancel, a late answer can still
    open the new order, or put a refusal into the closed window where the rep does not see it.
14. **MED — "Use today's prices" still loading while Preview and send is opened.** The send uses the saved prices;
    the editor can then show the fresh prices as applied. Check the prices in Preview and send before sending.
15. **MED — Extra quantity at today's price is compared without holding the price row on a quote still in date.**
    The order bills exactly the price the rep saw. A catalog change landing in the same instant does not reach that
    order, the same as an order made a moment earlier.
16. **MED — Rolling the app back while an order's answer is still unknown.** The older app does not understand the
    saved retry for an order with extra quantity at today's price and drops it, so the rep is not told the order was
    already made. Roll the app back before the database, and check the booking's orders after a rollback.

### Low

17. **LOW — Bookings with more than 1,000 different products.** The picker's lines are read in pages; today's
    prices are read in one request, so beyond 1,000 products some could stay stale.
18. **LOW — A quantity of fourteen digits or more.** The picker previews the typed decimal and sends a rounded
    number. No real order is that size; the input should refuse it.
19. **LOW — The rollback script checks function bodies and the trigger, not grants or settings.** If a later
    migration changes only who may run one of these functions, the rollback would not notice.
