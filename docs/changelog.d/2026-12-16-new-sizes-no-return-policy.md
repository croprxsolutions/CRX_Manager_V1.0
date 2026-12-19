## 2026-12-16 - No-return setting on the sizes added today

Migration `20270429140100_dec16_new_sizes_no_return_policy.sql` marks the 4 sizes added on 2026-12-16 from the 2027 pricing sheet as no return. None is a full tote. The app has no screen for this setting, so the change is a reviewed migration on the same locked path as `20270427160100`, addressed by product id only. Mason approved it on 2026-12-16 and asked for it to ship as a hotfix to `main`, applied after the v0.5.0 release.

Applied live on 2026-12-19 (ledger version `20261219164456`); all 4 read back at no return.
