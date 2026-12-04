## 2026-12-04 — Changing a product’s EPA number clears the prior label values

A product’s old REI, PHI, not-applicable flags, maximum label rate and unit, and unchanged signal word clear when the EPA number changes. Staff can then enter the values from the new label. Label Review refuses a draft tied to a different EPA number unless it applies only the matching EPA correction. Label Review and the Setup workbook tell staff to save the EPA number first when the same save would apply label values.

Migration `20270417095000_epa_change_clears_label_values.sql` is a local candidate. Rollout follows the Product Detail stale-save fix (#3074) and #2952 part 1 once both are merged and deployed.
