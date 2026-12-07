## 2026-12-06 - January 2027 product load: no-return and full-tote settings on four new sizes

Migration `20270419130000_jan2027_load_post_load_return_policy.sql` finishes the one-time January 2027 supplier product load. Four of the new sizes become no returns, and one of them (a 264-gallon tote) also becomes full totes only. The app has no screen for these two settings, so the change is a reviewed migration using the same locked path as the July no-return classification, addressed by product id only. Mason approved it on 2026-12-06 and chose to ship it with the weekly release.

Proof: a rolled-back local run showed it skips when the products are absent (staging), refuses if any of the four was already set to a different value, sets exactly these values with change-history rows, does nothing on a second run, and its undo resets only rows still at these values.

Not verified: the live run happens on release day. "Full totes only" is a label; Quick Delivery does not enforce it (true for the existing full totes too).
