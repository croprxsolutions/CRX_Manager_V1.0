## 2026-12-20 - Quote send role re-check: defaults pinned

- `20270429180100_quote_send_role_after_lock.sql` and its reverse script now also refuse when `create_quote_version`'s argument defaults have drifted (`CREATE OR REPLACE` resets them). Found by Luna; the real-schema prover still passes P1-P13.
