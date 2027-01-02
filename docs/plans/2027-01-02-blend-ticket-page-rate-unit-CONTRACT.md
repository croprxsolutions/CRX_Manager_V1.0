# Blend ticket page: a rate is not saved without its rate unit — behavior contract

Read at `origin/Dev` 05f78cbd51 (2027-01-02). Follow-up of `2027-01-02-blend-ticket-fee-and-rate-unit-CONTRACT.md` (PR 4888), which left the ticket's own page out. The rule is the one settled there, now on the second screen.

## Outcome and authority

- On the ticket's own page, **Save Changes** is refused while any product line has a rate above zero and no rate unit. The message is the new-ticket form's: "Pick the rate unit (per acre) for: <products>. The invoice is worked out from the rate and its unit."
- Picking or clearing the product on a line clears its rate unit, so it is asked again. Picking the same product again keeps it.
- A line whose product was switched off names it, "(switched off)", in the product box. Before, the box was blank, and only passing through it cleared the product. It can still be cleared on purpose.
- A line with no rate, or a zero rate, saves without a rate unit, as on the form.
- A seed or each product with no stock unit offers its unit size as the rate unit, as on the form and as the invoice reads it. Without this the page would ask for a unit it does not offer.
- **Who may act:** unchanged. **Server:** unchanged, as in PR 4888. `save_blend_ticket` still accepts a blank rate unit.
- **Smallest change:** the screen only, `src/pages/BlendTicketDetail.tsx`, with its tests and one corrected comment in `blendMathValidator.ts`. No migration.

## Facts

- `save_blend_ticket` stores an empty rate unit as NULL and keeps spaces. `create_invoice_from_blend_ticket` reads it as `COALESCE(NULLIF(btrim(btp.rate_per_acre_unit), ''), p.rate_unit)`, the product's usual unit.
- PR 4888 measured the cost on a local database: 2 pt/ac over 10 acres bills $100.00; with a blank unit on a product whose usual unit is fl oz it bills $6.25.
- The product picker on this page wrote only `product_id` and `product_name`, so the old product's rate unit stayed on the line.
- Ways a line gets a rate: the new-ticket form (asks since PR 4888) and this page. Reading a scanned ticket stores no rate (`20260714230100`, the OCR commit inserts no rate column).

## State and failure

- **Older tickets** with a rate and no unit open as before and nothing is written or filled in. The next save of ticket details asks for the unit, also when only a note was changed: the page re-sends every line, and a person picks the unit, never the app. Approving, application fields and filing are separate actions and do not ask.
- **Older tickets that nobody saves again** bill as today, and so does a line whose product was changed on this page before the fix and kept the old product's unit. The app cannot tell which unit was meant. Before field billing is used, the office looks over the rate and unit on tickets not yet invoiced.
- **Billed or filed tickets** are locked and never reach this check.
- **Unit list not loaded:** the existing "Units could not be loaded" refusal now counts a blank rate unit only on a line that has a rate, as on the form.
- **Timing:** the check runs before the save request and its retry key. Double click, retry, stale ticket and lost reply are as today.
- **An old browser tab** can still save a blank unit until it is reloaded.

## Proof cases

Unit tests in `src/pages/BlendTicketDetail.test.tsx`; S1, S2, S4 and S5 fail on the code before this change.

- S1. A rate typed on a line with no unit: save refused, product named; after a unit is picked the save sends it.
- S2. An older line with a blank unit opens unchanged, with no message, and is asked for at save; two such lines are both named.
- S3. No rate, or zero: saves without a rate unit.
- S4. Changing or clearing the product clears the rate unit; picking the same one keeps it.
- S5. An each product with no stock unit offers its unit size.
- S6. Passing through the box of a switched-off product changes nothing; emptying it clears the product.
- S7. A line being edited is not compared with a guessed unit. A failed unit list stops a rate with no unit, and not a line with no rate.

Running app and its database (`scripts/local-app/e2e/blend-ticket-page-rate-unit.spec.ts`):

- B1. An older ticket with a blank unit opens without a message, and its stored line is unchanged after the refused save.
- B2. With Pt picked and saved, Create Invoice bills 2.5 Gal and $100.00.
- B3. Changing the product and saving is refused until a unit is picked.

## Out of scope

- A server refusal of a blank rate unit. PR 4888 kept the rule on the screen; the database would also have to treat older tickets and old tabs.
- A warning when an older blank-unit ticket is invoiced.

## Open business decisions

None. The rule was asked for by Mason on 2027-01-02 ("this page should follow the same rule and wording").

## Challenge

`gpt-6.3-astra` at high, 2027-01-02, 40 findings, on the first version of this contract with the code. None changed the rule.

- Findings 1 and 16 (older lines with a wrong or missing unit still bill): right, and as settled in PR 4888. Now stated above with the office check.
- Findings 15, 25, 37 (an old tab or another caller can still send a blank unit): accepted, as in PR 4888. Ways in are listed under Facts.
- Findings 17, 18, 32 (nobody knows the unit, or the ticket was filed first): the ticket can be left unsaved, and approving or filing does not ask. Undo Filing, void and unpost are unchanged.
- Finding 10 (the quantity warning compares in the product's usual unit): right for a line being edited, which now waits for its unit as on the form. Kept for a line still as it was saved, because it really bills that way and the warning then agrees with the invoice.
- Findings 2, 6, 24, 29: a unit the invoice cannot convert is refused by the invoice (`BLEND_TICKET_UNIT_UNCONVERTIBLE`), so it cannot bill a wrong amount. A counted product with neither a stock unit nor a unit size is refused there too.
- Findings 3, 4, 5, 8, 20, 22, 31: the name, quantity, lot number and "Verified" mark behave as before. Only the rate unit decides the billed quantity. Going A, B, A asks again on purpose.
- Findings 7, 9: the fallback is the form's. Hiding MG for a product sized in grams is the existing rule for gram-stocked products.
- Findings 11, 12, 13: same rule and wording as the form. A rate below zero is refused by the invoice.
- Finding 14: the order is the form's: unit list problems first. Findings 21, 23, 26 to 28, 30: permissions, the reads, the lock while saving, the retry key and the stale-ticket check are unchanged and have their own tests in the same file.
- Findings 19, 38: wording corrected. Findings 33 to 35: the tests and the page walk were written after the packet was made; clearing the product was added to S4. Finding 36: nothing is counted on live from here; field billing is off.
- Findings 39, 40: the design is already the narrow one. Highlighting boxes is not added.
