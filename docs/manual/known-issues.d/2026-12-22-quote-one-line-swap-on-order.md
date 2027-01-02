## 2026-12-22 — LOW: swapping two equal-cost quote lines for one can fail with a raw error when one is on an order

- A saved quote has two lines of a product at the same recorded cost, and one of them is on an order. Removing both and
  adding one new line reuses whichever saved id sorts first. When that is the line not on the order, the save fails at
  commit with a foreign-key error (`order_items.quote_item_id`) and nothing changes. Pre-existing; found by Luna on the
  `20270430140000` review.
- Staff can keep the ordered line and change it. Production had 0 order lines naming a quote line on 2026-12-22.
- Fix when that code is next opened: prefer the saved line that is on an order.
