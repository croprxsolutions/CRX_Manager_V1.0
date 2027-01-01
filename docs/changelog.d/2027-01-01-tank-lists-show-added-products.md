## 2027-01-01 - A product added at the tank shows on the applicator phone and in the mixer's last mix

New migration `20270507000000_tank_lists_show_added_products.sql` (not applied anywhere live; goes after `20270505070000`).

- A product added at the tank by hand was missing from the applicator phone's tank list and from the mixer's "Last mix" line, though the office review, the spray record and the bill had it. Both now name it, on every job of that tank. What is tied to another job of a shared tank still does not show.
- The phone says that such an amount was "added to the whole tank", because a planned amount is only this job's part.
- "Last mix" shows the amount of a product that has no rate, as "1 gal mixed". It showed a bare name. A rate now always reads per acre there.
- The phone no longer prints "/ac" twice when the saved unit already says per acre.

Contract: `docs/plans/2027-01-01-tank-list-products-CONTRACT.md`. Proof: `prove-tank-lists-show-added-products-real-schema.mjs`.
