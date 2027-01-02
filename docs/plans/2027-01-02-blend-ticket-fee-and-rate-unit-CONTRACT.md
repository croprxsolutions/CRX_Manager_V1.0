# Blend tickets: a switched-off service still bills, and a recipe line asks for its rate unit — behavior contract

Read at `origin/Dev` 092a251ac3 (2027-01-02). Two small changes that share one record (the blend ticket) and one reader (its invoice). The database change and the screen change do not depend on each other.

## Outcome and authority

- **A. Fee (Mason, 2027-01-02, "Still charge it").** A blend ticket that carries an application service is billed that service's per-acre fee, also when the service was switched off before the invoice was made. Same rule as jobs (`docs/manual/decision-log.d/2026-12-03-retired-service-keeps-job-fee.md`). The office can still pick "None" on the ticket before it makes the invoice.
  - Acceptance rule: for two otherwise identical tickets, switching the service off changes nothing on the invoice: same lines, acres, rate, cents, cost, totals, shares, service id and audit amounts.
  - Smallest change: re-emit `create_invoice_from_blend_ticket` from `20270508160000` without the `is_active` test. Apart from one comment that states the rule, the rest of the body, and its arguments, settings and grants, stay the same.
- **B. Rate unit (issue 4784, part 1).** A recipe stores a rate but not its unit. Picking a recipe on a manual blend ticket leaves each line's rate unit blank, and the ticket cannot be saved while a line with a rate above zero has no rate unit. Lines typed by hand on that screen follow the same rule, as job lines do. The message names the products. Picking or changing the product on a line clears its rate unit, so it is asked again.
  - Blank alone is not enough: the invoice reads a blank unit as the product's usual unit, which is the same guess.
- **Who may act:** unchanged. The invoice function keeps its role, own-ticket and page checks; `create_blend_ticket` is not touched.
- **Screen for A:** the ticket page reads only active services and calls a switched-off one "Saved service unavailable". It now shows the service's name with "(switched off)". It does not promise a charge: a customer's own rate can be zero, and grower-share acres carry no separate fee. A switched-off service is offered only on the ticket that already has it.

## Facts

- Reproduced on a local database with every `Dev` migration, 10 acres, a product at $40.00/Gal whose usual rate unit is fl oz:
  - 2 pt/ac bills 2.5 Gal, $100.00. The same line in the guessed fl oz bills 0.1563 Gal, $6.25. A blank unit also bills $6.25.
  - A $9.00/ac service adds $90.00. After the service is switched off the line is missing and nothing says so.
- The fee test is `20270508160000_farm_own_price_level.sql`, `v_has_app_service := FOUND AND id IS NOT NULL AND COALESCE(is_active, false)`. It is the only newest body of this function.
- The unit guess is `applyRecipe` in `ManualTicketCreate.tsx`; the fallback is `COALESCE(NULLIF(btrim(btp.rate_per_acre_unit), ''), p.rate_unit)` in the invoice function.
- `application_services.bills_customer = false` cannot be saved today (`20270419180000`), and this function does not read it. Unchanged.
- `application_services_select` lets the office read inactive services.

## State and failure

- **Automatic record changes:** none new. No stored row changes. Invoices already made keep their amounts. A ticket not yet invoiced whose service is switched off gets the fee at the service's stored rate or the customer's season rate.
- **Existing tickets with a guessed or blank unit** are not changed: the app cannot tell a guess from a choice. They bill as today.
- **Timing:** double click, retry and replay are the invoice function's own and unchanged. A retry of an invoice made before this change returns that invoice, without the fee. A service switched off while the invoice is being made gives the same fee either way.
- **An uncertain save on the manual ticket** resends its frozen ticket unchanged, so neither unit check applies to it; otherwise it could never be settled. Such a ticket, started before the update, can still be created with a blank or guessed unit. That is limited to the browser tab it was saved from.
- **Undo:** void and unpost unchanged.

## Delivery

One PR into `Dev`, with the migration. Old and new screens work with either database body. Before a live apply: the app version with the ticket page's new wording goes first, and the office looks over the tickets not yet invoiced whose service is switched off.

## Proof cases

Database (`scripts/smoke/prove-blend-ticket-retired-service-fee-real-schema.mjs`, disposable local database):

- D1. When a ticket's service is switched off through the admin save and the ticket is then invoiced, the invoice equals the one from a matched ticket invoiced while the service was on. Fails first on the old body (no fee line). Fractional acres.
- D2. The same on a field shared by two farms: one farm on a season rate of its own, one on the default; and a season rate of zero stays no fee.
- D3. A ticket with no service still has no fee line.
- D4. A rep bills their own ticket with the fee; a driver and a signed-out caller are refused and nothing is written.
- D5. Downstream: the invoice with the switched-off service's fee posts.
- D6. Apply, undo, apply again; invoices already made do not change; arguments, settings and grants stay the same.
- D7. A retry with the same key after the switch-off returns the same invoice and makes no second one, also for an invoice made before the update.
- D8. A fee under the service's cost asks an admin for the same approval, and refuses a rep the same way, as while the service is on.
- D9. A ticket created with pt bills 2.5 Gal and $100.00; the same ticket created with fl oz bills 0.1563 Gal and $6.25. The unit picked on the form is the unit billed.

Screen (unit tests plus the running app):

- S1. Picking a recipe leaves the rate unit blank, keeps the rate, and Save is refused with the product named; after a unit is picked the save sends that unit.
- S2. A line typed by hand with a rate and no unit is refused the same way; a line with no rate is not.
- S3. An uncertain attempt with a blank unit can still be resent, also when the unit list fails to load.
- S4. No check on the form compares the recipe's quantity with a guessed unit.
- S5. The ticket page names a switched-off service on the ticket that has it, and does not offer it on others.

- S6. Picking or changing the product on a line clears its rate unit.

## Out of scope

- A unit column on recipes, and the label lookup (issue 4784, part 2).
- The ticket's own page. A line added there, or a rate typed there, can still be saved without a rate unit and then bills in the product's usual unit. Changing a product there keeps the earlier rate unit.

## Open business decisions

None. A was settled by Mason on 2027-01-02.

## Challenge

`gpt-6.3-astra` at high, 2027-01-02, 34 findings, on the first version of this contract. It saw the contract and code excerpts only. None changed the fee rule.

- Findings 1, 2, 3, 33 (the label "still charged" can be untrue): right. The label is now "(switched off)", which is true under both database bodies.
- Finding 19 (changing the product keeps the earlier product's rate unit): right. It is cleared and asked again.
- Finding 20 (the quantity check still used the product's usual unit): right, and already S4. A line with a rate and no unit is left out of that check.
- Finding 22 (a seed or each product with no stock unit offers no rate unit): right. The rate picker falls back to the product's unit size, as the invoice does.
- Finding 29 (the older "units could not be loaded" check blocks resending an uncertain ticket): right. It no longer applies to a resend (S3).
- Finding 30: accepted and now stated above.
- Findings 7, 21, 32: proof cases added (D8, D9, and D7 for an invoice made before the update). Findings 6 and 8: the proof checks that the switch-off changes no rate, cost or ticket, and checks fee, cost and totals as fixed numbers.
- Finding 4: a ticket's service is a foreign key without delete rules, so the record cannot be missing. Finding 5: `bills_customer` is NOT NULL and cannot be saved as false; the on/off flag cannot be empty. Finding 10: one rate per customer, service and season is a unique constraint. Finding 14: admin, office and sales rep can all read switched-off services. Finding 13: the page refuses to invoice while a change is unsaved. Findings 15 to 17: the page reads one list and filters it, so loading, failure, retry and navigation work as before; the list is used nowhere else.
- Findings 9, 11: no other pricing rule changes. The rate is the one in force when the invoice is made, as for a service that is on.
- Finding 12: the database does not stop a stale page from saving a switched-off service on another ticket. As today, and it then bills, as on jobs.
- Findings 18, 23 to 28, 31: roles, retired products in recipes, lines with no rate, the message wording and the lookup after a lost save stay as they are. A line added later on the ticket's own page is out of scope, as stated above.
- Finding 34: the narrow design was already this one.

## Unsettled saves (follow-up, 2027-01-02)

Screen only; `create_blend_ticket` is not touched. It takes the ticket's id from the form, so sending the same ticket again can never make a second one. Only a new id can.

- **Rule:** the form gives up an id only when no send of it can still finish: the ticket was found, or it was not found and the database gave a definite refusal. A lost reply, or a retry cancelled while it waited behind its own first send, keeps the id and the frozen ticket.
- **No expiry:** the kept ticket stays until it is settled. Once the 24-hour receipt is gone, a resend of a saved ticket is refused for its duplicate id, the ticket is found, and the form reports it as saved.
- **Late answers:** a save whose form was closed, or whose user changed, clears its own record only. It does not close, reset or unlock the form open now. A late save refreshes the ticket list; if that refresh fails, the page and the open form stay.
- **Limit, unchanged:** a closed tab or another device forgets the unsettled ticket.
- **Proof:** unit tests for each case, failing on the old form first, and `scripts/local-app/e2e/blend-ticket-slow-save.spec.ts` with the first save landing after the lookup.
