## 2026-12-22 - The over-label rate warning compares ounces with pounds, pints, quarts and gallons

A job or field invoice line now shows the "Over label rate" warning when its rate and the product's label maximum are in different units of the same kind: dry ounces against pounds, or fluid ounces against pints, quarts or gallons. Before, any difference in unit skipped the check, so a rate over the label showed only a grey "Units differ — rate not checked" note. A bare "oz" is read as fluid on a liquid product and as weight on a dry one. Weight is still never compared with volume, and a rate on another basis (per cwt, per 1000 ft, per 100 gal) is still not compared with a per-acre maximum.

Lines of the same product on one job or invoice are now added together, because each line's rate goes on every acre: 24 oz of ours plus 1.5 pt of the customer's warns against a 1 qt/A maximum. Before, each line was only checked alone.

The warning now names both units, for example "40 Dry oz > 2 lb/A". It stays a warning unless the existing label-rate setting is on "block"; no setting, saved rate, price or quantity changes. The database's Watchdog flag still compares matching units only: `docs/manual/known-issues.d/2026-12-22-watchdog-label-rate-units.md`.

Tests: `src/lib/labelGuardrails.test.ts`, `src/components/field-app/FieldAppChemicalEntry.test.tsx`, and the local browser spec `label-max-unit-conversion.spec.ts`.
