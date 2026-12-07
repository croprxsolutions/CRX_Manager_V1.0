## 2026-12-02 — Gram and milligram pricing for field applications

Dry products sold by the gram or milligram can use ounce rates on standalone field application invoices. The writer and the chemical entry estimate use the catalog dry weight factors. Shared conversions used for inventory and blend tickets retain their existing rules.

Preview shows how many gram or milligram lines will be priced on Save. Transfer, job split, and blend invoices still refuse these conversions for products sold in grams or milligrams (#1933).

If a quantity is too large to record, a positive metric price or cost would round to zero cents, or a manual cost has no unit, Save explains what to correct. Productless dry form selection remains open in #1933.

A gram or milligram line's rate must have at most four decimal places (Mason, 2026-12-06): Save refuses a longer rate in plain words rather than rounding it, so the charge always matches the typed rate and saving a reopened draft does not change it. Save also refuses a positive amount that would round to zero in the sold unit, rather than billing it at $0. The customer year-end summary now lists a product once per unit, so amounts recorded in grams and ounces are no longer added together. A reopened invoice shows Total Applied in the application unit, not the billed gram quantity. Preview's notice counts every line Save prices through grams or milligrams, including pound rates.
