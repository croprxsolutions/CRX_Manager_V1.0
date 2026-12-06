## 2026-12-02 - Rate Review and the approved-rate switch check product-size label limits

Both checks now use label maxima saved on active product sizes, alongside the EPA registry. The lowest comparable maximum applies. An incompatible maximum is marked as unchecked. The size limit uses a saved number and free-text unit. The app does not verify those values against the label.

A stricter size maximum can cause an already-approved rate without a saved reason to fail the Rate Review outcome re-check. Reopen it, save a reason or lower the rate, then reapprove it and reconfirm the outcome. Switching to an above-limit approved default requires a separate reason for the switch. The switch counts the trimmed reason in Unicode code points, as PostgreSQL does.

Typecheck and 82 focused frontend tests passed. The migration passed the static SQL audit. Claude still needs to run the 13-case disposable Docker proof before delivery.
