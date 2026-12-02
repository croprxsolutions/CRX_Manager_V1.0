**LOCAL CANDIDATE — NOT APPLIED.** Issue #1933. `20270414030000_field_app_pricing_unit_gaps.sql` (SQL sha256: `fd2e85fc8ed17b13672e6fd479c3d350099b1c656a379b6ba48f0d819b0096cc`). The standalone field application invoice writer uses a private converter for the seeded dry gram and milligram factors. The shared quantity converter retains its existing definition.

The writer checks that a converted quantity fits at four decimal places before calculating whole cents with `safe_cents_qty`. It refuses positive metric per-unit amounts that would round to zero cents and requires a unit for productless lines with a typed cost. The postflight verifies the installed writer and private converter body hashes and checks that PUBLIC, anon, authenticated, and service_role cannot execute the converter. A reviewed reverse can restore the writer from `20270205100000_field_app_refuses_payer_change.sql` and remove its private converter.

Transfer, job split, and blend invoices still refuse these conversions for products sold in grams or milligrams (#1933).

The disposable real-schema check is `node scripts/smoke/prove-field-app-unit-gaps-real-schema.mjs`. It uses Docker and prints `FIELD_APP_UNIT_GAPS_PROOF_PASS` after the current billed schema and historical grower-share cases pass.
