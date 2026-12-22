## 2026-12-21 — Saving a delivery edit keeps tote numbers and notes (database half)

Database half of #2921, #2922 and #2923; not applied live. Migration `20270429220200`:

- Saving a scheduled delivery keeps each line's tote number and note.
- The save can empty the address, time, window or notes on purpose. The screen that asks for it is the next PR.
- The save can name the version its form opened with, and is refused whole when the delivery changed since. The screen sends it in the next PR.
- Every edit needs the Deliveries page (Mason, 2026-12-21): the Edit form, reschedule and change driver. A deleted delivery is refused by all three, and direct row updates, which nothing uses, are switched off.

Works with the screen already deployed: both new arguments are optional. Contract: `docs/plans/2026-12-21-delivery-edit-save-CONTRACT.md`. Proof: `node scripts/smoke/prove-edit-delivery-save-keeps-real-schema.mjs`.
