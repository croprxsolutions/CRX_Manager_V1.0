## 2027-01-02 — The blend ticket's own page asks for the rate unit too

- On a blend ticket's own page, Save Changes now stops while a product line has a rate and no rate unit, and names the products. The new-ticket form has asked since PR 4888. Before, the invoice used the product's usual unit: 2 pints an acre could bill as 2 fluid ounces.
- Changing the product on a line there clears its rate unit, so it is picked again. Before, the old product's unit stayed.
- A ticket saved earlier without a unit still opens, and nothing is filled in for it. The page asks the next time its details are saved.
- A product that was switched off since is named on its line, "(switched off)". Before, its box was blank, and only tabbing through it cleared the product.
- Invoices already made do not change, and the database is unchanged.
