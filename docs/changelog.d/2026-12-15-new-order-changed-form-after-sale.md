## 2026-12-15 - New Order: a changed tab is no longer told its order "was already created" (#3766 follow-up)

When two tabs held the same New Order draft and one sold it, the other tab, changed since (another customer, other lines), was told "This order was already created" for an order holding none of its changes, and "Start a new order" then wiped them. Now:

- The sold order records what it was made from (the exact create arguments, trimmed and normalised, without who pressed). A press on a form that would send the same thing (for example a PO with only a trailing space) still says the order exists and sends nothing.
- A press on a form that really differs sends nothing and shows a banner: "This draft was already sold as an order. Your changes are still here and nothing was sent." **Make these changes a new order** gives the form a new sale id on that click only; the next Create runs once. **Open the sold order (new tab)** keeps the edits on screen. The shared saved draft is not rewritten by this path.
- A Create press that waited behind another tab is dropped if the form or its sale id changed before it ran.

Screen only; no database change. Sales recorded before this change carry no arguments record and keep the old notice.
