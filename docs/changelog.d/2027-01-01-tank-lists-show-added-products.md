## 2027-01-01 - A product added at the tank shows on the applicator phone and in the mixer's last mix

New migration `20270505240000_tank_lists_show_added_products.sql` (not applied anywhere live; goes after `20270505070000`).

A product put in at the tank that was on no job's plan was missing from the applicator phone's tank list and from the mixer's "Last mix" line, though the office review, the spray record and the bill had it. Both now name it, on every job of that tank. A product planned on another job of a shared tank still does not show.

Contract: `docs/plans/2027-01-01-tank-list-products-CONTRACT.md`. Proof: `prove-tank-lists-show-added-products-real-schema.mjs`.
