## 2026-12-22 — A saved recipe stores its rate without the unit it was written in

**Severity:** MED. **Area:** Jobs, recipes. **Status:** OPEN.
**Owner:** unassigned.

`blend_recipe_items` has `rate_per_acre` but no rate unit. Since the job line change of 2026-12-22, a loaded recipe line leaves Rate Unit blank and the job cannot save until a person picks one, so a rate is never guessed. A person can still pick the wrong unit, and the screen cannot tell. The fix is a `rate_unit` column that `save_blend_recipe` writes and the job screen reads, with existing rows left blank so they keep asking. Do it after PRs 4491 and 4499, which change how records save. Production held no recipe items on 2026-12-22.

Three related gaps to close in the same change:

- A blend ticket made from a recipe (`src/components/blendtickets/ManualTicketCreate.tsx`) still shows the recipe's rate with the product's usual rate unit, which may not be the unit it was written in. The ticket's quantity comes from the recipe's stored total, not from that rate. The invoice does not use that quantity: it bills the rate in the guessed unit over the ticket's acres. A recipe saved at 2 pt/ac can load as 2 fl oz/ac and bill a sixteenth of what was applied, so check the ticket's rate and unit before invoicing it (GitHub issue 4784).
- `blend_recipe_items.quantity` keeps 2 decimals while a job line keeps 4. Save as Recipe refuses a total that this would really change, so small amounts must be saved in a smaller unit. Widening the column removes the limit.
- A recipe line kept as a fixed total has no rate, so a blend ticket made from it cannot be invoiced until someone types one. Nothing is billed wrongly.
