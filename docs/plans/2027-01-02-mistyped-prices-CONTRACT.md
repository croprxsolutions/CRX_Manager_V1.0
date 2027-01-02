# A mistyped price is refused, never saved as $0 — behavior contract

Read at `origin/Dev` ef7c33d4a4 (2027-01-02).

## Outcome and authority

- **Rule (Mason, 2027-01-02):** a price the app cannot read stops the save with a plain message. An empty box and a real typed 0 keep working as they do today.
- **The shared reader** (`parseDollarsToCents`, `parseDollarsToCentsSigned` in `src/lib/parseCents.ts`) answers `null` ("refused") for text it cannot read: two points, an exponent, a minus sign that is not first, or no digits. It answered 0. A blank box, or only spaces, is still 0. `null` is already its answer for a fraction of a cent, and every caller already stops on it.
- **Screens that could save $0 from a typo** read the typed text with the existing `readDollarEntry`, or hand it to the check they already have.
- **Who may act:** unchanged. **Server:** unchanged; it receives the amount already read (whole cents; dollars for a rebate) and cannot tell a typo from a real 0. No migration.

## Facts

Reproduced with failing tests on today's code. A text box hands over whatever is typed. A number box in Chrome drops a second point (`12.3.4` becomes 12.34, which the person sees), but it lets `1e5` through, and it hands over an empty text for half a number such as `12-` or `1e` while the box still shows it.

Every use of the reader, and whether a mistyped amount could be saved as $0 before this change:

| Screen | Could it? | Now |
|---|---|---|
| Blend Recipes, price per unit | **Yes**: `12.3.4`, `1e5`, `abc`. It also guessed: `12,50` saved $1,250.00 and `-5` saved $5.00 | Refused, product named |
| Application Service: default rate, cost, customer rate | **Yes**: `1e5`; `12-` for the rate and the cost | Refused |
| Field invoice, chemical unit price | **Yes**: `1e5` became a $0 price for every farm | The key is refused, the last good price stays |
| Customer credit limit | **Yes**: `1e` or `12-` turned the box to 0 at once | The key is refused, the last good amount stays |
| New vendor bill, adjustment | **Yes**: `12-` counted as no adjustment | Refused by the check it already had |
| Field invoice, Discount Earned | **Yes**: `12-` counted as no discount (printed only, not in the total) | Refused by the check it already had |
| Rebate program, rebate amount | **Yes**: `12-` counted as no amount | Refused by the check it already had |
| Call Lists, minimum prior spend | Not saved. `1e5` listed everyone | Refused |
| Split invoice: unit price, flat fee, per-person price | No, $0 is refused. On the customer's own product, billed at $0 anyway, it was accepted | Refused |
| Invoice line price, job line price and cost, field job billing price | No, checked as typed | Same |
| Payments, write-off, prepay, refund, credit, opening balance | No, checked as typed | Same |
| Vendor bill edit and payment, new vendor bill subtotal, rebate claim | No, checked first | Same |
| Purchase order cost, PO import, product MSRP, quick price change | No, checked first | Same |
| Quote lines, reports, product prices put on an invoice or job | No, they read stored numbers | Same |

## State and failure

- **Recipes, services and customers already saved** are not changed. The app cannot tell a $0 that came from a typo from a real one.
- **Boxes changed from number to text** (service rates and cost, bill adjustment, Discount Earned, rebate amount): they show exactly what was typed, so the check sees it. The phone keeps its number keyboard, except for the bill adjustment, which needs a minus key. The up and down arrows are gone. `$` and thousands commas are read on the service boxes; the other three refuse them with their existing message.
- **Typing refused key by key** (chemical price, credit limit, as before): the box goes back to the last amount that could be read and shows it. That amount is what saves.
- **Timing, retry, double click:** every check runs before a new save request and its retry key. Trying an unanswered recipe save again sends the very same request, as today.

## Proof cases

Each fails on the code before this change, except the "still works" cases.

- P1. The reader refuses `12.3.4`, `1e5`, `abc`, `$`, `.`, `12-34`, `50-`, `-`; blank, spaces, `0`, `0.00` and `$0` are 0.
- P2. Blend Recipes: a typo is refused with the product named, nothing is saved and the text stays; blank and 0 save 0; `$1,234.56` saves 123456.
- P3. Application Service: a typo in the rate, the cost or a customer's rate is refused, and so is a customer's rate of only spaces; an empty rate and a typed 0 cost save 0.
- P4. Field invoice chemical price: `1e5` changes nothing.
- P5. Credit limit: half a number changes nothing; clearing the box still sets 0.
- P6. Bill adjustment, Discount Earned and rebate amount: `12-` is refused and nothing is saved.
- P7. Running app: P2, P3 and P5 in the practice app, with the stored row read back (`scripts/local-app/e2e/mistyped-prices.spec.ts`).

## Out of scope

- Boxes that do not use this reader.
- Spray rate (per acre) and quantity boxes.
- Finding or fixing $0 prices already stored.

## Open business decisions

None.

## Challenge

`gpt-6.3-astra` at high, 2027-01-02, 67 findings, on the first version of this contract with the code. None changed the rule.

- Finding 7 (a customer rate of only spaces saves $0 in a text box): right, and new with this change. Refused now.
- Findings 12, 13 (a typo was told it had too many decimals): right. The split invoice keeps its own message, and the chemical price and credit limit say what to type.
- Findings 33, 36, 23: wording corrected above.
- Findings 1 to 3, 10 (the shared reader still drops letters and a minus sign): the boxes that call it directly are number boxes, which drop letters. The boxes where a person types free text use the strict readers. Making the shared reader strict would change every caller and is not needed for the rule.
- Findings 4 to 6, 15, 17 to 19, 61, 63: the chemical price and credit limit keep their existing design: a key that makes no amount is refused and the box shows the amount that will save. Clearing them sets 0, as today (Mason: an empty box keeps working).
- Findings 8, 9, 32: amounts past 90 trillion dollars.
- Findings 14, 24: the customer's own product is listed at $0 whatever is typed (`2027-01-02-split-customer-supplied-CONTRACT.md`).
- Findings 11, 16, 20 to 22, 25, 26: as today. Spaces in the bill adjustment are refused, not guessed.
- Findings 29 to 31, 35, 37 to 50: permissions, the save functions, retries, late replies, old tabs and stored rows do not change here.
- Findings 27, 28, 34, 51 to 60: the table under Facts lists every use in `src/`. The tests, the walk with real typing and the full suite were not in the packet; results are in the PR.
- Findings 62, 64 to 67: this is the chosen design. No new error types are added.
