# Invoice reads and recipe saves by role: behavior contract

Read at `origin/Dev` 698ade1768 (2026-12-31). Production checked read-only the same day. Follows
`2026-12-31-crew-service-names-CONTRACT.md`, which left both items out of scope.

## 1. Outcome and authority

**Business result (Mason, 2026-12-25 and 2026-12-31):** drivers and applicators see no money.

**Rules**
- **Invoice reads:** admin and Office read every invoice. A sales rep reads an invoice they created or are the salesperson on.
  No other role reads invoices.
- **Completion reply:** completing a delivery still names the draft invoices it made; the reply carries no amount.
- **Recipe saves:** a blend recipe and its lines are written by an admin, or by the sales rep who created the recipe. This is
  the rule `save_blend_recipe` already uses.

**Facts**
- The rules on invoice lines, shares, billing sets, tax and discount rates and return sources look the invoice up as the
  caller, and the view `invoices_postable` runs as the caller, so all follow `invoices_select`. Some keep a narrower test of their
  own (field billing sets and line shares: Office only when named on the invoice). `delivery_billing_remainders` also runs as the caller; its rows start from
  the deliveries and order lines the person may read, so crews read none and a rep reads what they read before.
- `get_invoice_early_pay` runs as owner and carries its own copy of the rule, so it changes with it.
- No file in `src/` or `supabase/functions/` reads the reply's amounts. Field Stop shows invoice numbers on purpose.
- `is_admin()`, `is_office()` and `is_sales_rep()` each require an active profile.
- No driver or applicator screen needs an invoice, and only the Blend Recipes page (admin, sales reps) writes recipes directly.

| File | Change |
|---|---|
| `invoice_reads_by_role` | `invoices_select` and `get_invoice_early_pay` follow the invoice rule above. The completion reply drops its two amounts, and so do replies already saved for a retry. |
| `recipe_saves_by_role` | The two write rules on `blend_recipes` and the three on `blend_recipe_items` follow the recipe rule above. |

No screen, table, column, function name, grant or index changes. The only rows touched are the saved replies.

## 2. State and failure

- **Office roles** read and write as today. A former rep moved to Office keeps every invoice read. Office has no recipe page.
- **Completion:** stock, order lines, invoice rows, audit log and notices are the same. Double click, retry and a lost reply behave as
  today; a retry is matched on key, person and request, never on the reply.
- **Role changes** take effect on the next statement, as with every other row rule.
- **Saved replies:** the file waits for a completion that is running, and a new one waits for the file, so no older reply is
  saved after the clearing. The release still re-counts them (expected 0).
- **Rollout:** database only; works with the app already deployed. The two files do not depend on each other. On live they follow the two
  held crew-price files with lower stamps, or are re-stamped.
- **Undo:** correct forward, keeping the role test. The reverse scripts are for the proof's throwaway database.

## 3. Proof cases (real migrated schema, each user as `authenticated`)

1. When an assigned driver completes a delivery, then the draft invoice, its lines and the stock are the same as before the change,
   and every invoice read listed above returns no rows to a driver.
2. When the reply, a retry, or the error for a changed retry is read, then invoice numbers are there and no amount is. A reply saved
   earlier loses only its two amounts.
3. When an applicator, commission recipient or switched-off account reads invoices, then 0 rows.
4. When admin, Office, the creating rep or the salesperson reads, then the same rows and values as before. Another rep: 0 rows, as before.
5. When a role other than admin or sales rep writes a recipe or a line, then it is refused or changes 0 rows.
6. When a rep or admin saves through the save function or deletes from the page, then it works as before; a rep cannot change
   another rep's recipe.
7. When a file is run outside one transaction, twice, or over a rule or function it was not written against, then it refuses and
   changes nothing. When a completion is running, the invoice file waits or stops; one that starts during the file replies without amounts.
8. When a driver opens a completed delivery in the local app, then the page loads with no error and no amount.

Proof: `node scripts/smoke/prove-invoice-reads-recipe-saves-by-role-real-schema.mjs` (cases 1 to 7) and
`scripts/local-app/e2e/invoice-reads-recipe-saves-by-role.spec.ts` (case 8, and the rep's recipe delete).

## Challenge

Astra (gpt-6.3-astra, high), one cold challenge on 2026-12-31: 54 findings. Fifteen changed the contract, among them clearing
earlier saved replies and proving both views. Nine went away with a screen change that turned out not to be needed. The rest were
answered from live rules and code, by a proof case, or as unchanged earlier behavior. One targeted re-check of the saved-reply step:
14 findings; four adopted (exact field checks), the rest answered or accepted as listed under State and failure.

## Open business decisions

None.
