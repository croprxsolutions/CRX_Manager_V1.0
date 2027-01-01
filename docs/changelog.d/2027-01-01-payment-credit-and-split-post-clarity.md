## 2027-01-01 - Payments, split posting and prepay say what they will do

Screens only. No price, balance, posting rule, permission or database object changes, and nothing is applied automatically.

- **Record Payments** shows the customer's unapplied prepay and open credit memos beside the open invoices, with the net account balance, before a check is applied. A read that fails says so with Try again. A sales rep sees only their own invoices and credit memos, so no net is shown to them.
- **Customer page:** the AR figure that already takes credit memos off is now called "AR after credit memos" in both places (same figure, `decision-log.d/2026-12-10-office-prep-card-ar-nets-credits.md`), and the Call Prep card says "Credit limit" or "No credit limit" where it said "Credit". The Financials tab adds the net account balance and how it is made.
- **Posting a split chemical sale** names every payer, invoice and total that will post together, and the confirm closes if another invoice is loaded behind it. A single invoice keeps its words.
- **Prepay > Apply to Invoices** names the payment leftover money came from (`src/components/prepay/prepayOrigin.ts`) where it said "No Check #", and says a label such as Parts/Service is only a note that does not limit which invoice the money can pay.

Browser proof: `scripts/local-app/e2e/payment-clarity.spec.ts`.
