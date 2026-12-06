## 2026-12-02 - Rate Review and the approved-rate switch check product-size label limits

Both checks now use label maxima saved on active product sizes, alongside the EPA registry. The lowest comparable maximum applies. A size maximum whose unit cannot be read or compared (for example `ton/acre` on a pound product) now needs an over-label reason, and the screens name that size (Mason, 2026-12-06). An EPA maximum that cannot be compared, or a size maximum on another basis, is still marked as unchecked. The size limit uses a saved number and free-text unit. The app does not verify those values against the label.

A stricter size maximum can cause an already-approved rate without a saved reason to fail the Rate Review outcome re-check. Reopen it, save a reason or lower the rate, then reapprove it and reconfirm the outcome. Switching to an above-limit approved default requires a separate reason for the switch. The switch counts the trimmed reason in Unicode code points, as PostgreSQL does.

Size maximums replace the registry only when every active size in the group has a comparable one. If only some sizes have one, the sizes without one still depend on the registry, so a registry gap leaves the group "not checked" rather than "within". The migration is restamped `20270418140000` and proved with a 27-case disposable Docker run.
