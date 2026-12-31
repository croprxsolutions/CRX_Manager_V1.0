## 2026-12-31 — Prepay Credits: an edit no longer puts an old balance back

- **Edit Prepay Credit:** saving a note, reference or bucket never changes the balance, and a changed balance is checked just before it is sent and refused when the stored one moved since the form opened (#4309). A change in the instant between that check and the save is not caught; that needs a database change.
- **A save whose reply was lost** and that arrives late cannot replace a newer edit made before the Prepay Credits tab is left. A save without an answer after 30 seconds frees the window.
- **While it saves** the form is locked, and a late reply no longer replaces another customer's credits.
- **Screen only.** Contract: `docs/plans/2026-12-31-prepay-credit-edit-CONTRACT.md`.
