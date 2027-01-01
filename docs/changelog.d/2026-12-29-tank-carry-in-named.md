## 2026-12-29 — Mixer tablet: the mix form names what the rig carries in

New migration `20270505080000_rig_carry_in.sql` (not applied anywhere live). It goes first, then the screen. Field loading is still switched off.

- Before Confirm, the form lists each product in the leftover with an estimated amount, and marks the customer's own. Before, it gave only the gallons.
- It shows the leftover to everyone who may mix, also when the earlier job is closed or invoiced, and for a rig with no open job. Before, it could say nothing while the saved tank still counted it.
- When there is nothing to count, it says why: no earlier load, nothing left, never recorded, passed over, or already counted. When it cannot be read it says so and offers Try again.
- A rig that is no longer in use is cleared from the form, and what was typed stays.
- An amount that cannot be trusted reads "amount not known"; the product is still named.
- The job list's carried figure points to the form. The saved tank shows a trace as "less than 0.01", never 0, and marks the customer's own.
- The form, or a saved tank, opened from the job list starts at the top. Before, it stayed as far down as the list was scrolled, which could leave this notice off the screen.
- What Confirm saves, stock and billing are unchanged.

Contract: `docs/plans/2026-12-29-tank-carry-in-named-CONTRACT.md`. Database proof: `prove-field-rig-carry-in-real-schema.mjs`.
