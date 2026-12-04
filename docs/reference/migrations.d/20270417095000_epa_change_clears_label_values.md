**LOCAL CANDIDATE — NOT APPLIED.** `20270417095000_epa_change_clears_label_values.sql` (SQL sha256: `3dec9e1a059189ce13d50800838430751e85578364c25eb82bbfc755d2f98743`). Clears prior label values on EPA changes and refuses conflicting Label Review and Setup workbook saves.

Release after #3074 and #2952 part 1 are merged and deployed. The migration replaces three existing function bodies and performs no backfill. A rollback re-emits the pinned predecessor bodies. Cleared label values require re-entry from the correct label.

After a future apply, refresh the schema registry from that database and refresh the workbook smoke pin in `scripts/smoke/smoke-product_setup_workbook.sql`. Re-run the live database sweeps and review the existing `apply_product_setup` sweep exception against the new implementation before refreshing its definition pin.
