# Receiving a return: behavior contract (2026-12-22, #4359)

- **Decision (Mason, 2026-12-22):** sales reps, as well as admins, can receive an approved return into stock.
- **Smallest change.** `src/pages/Returns.tsx` shows "Receive & Restock" on an approved return to a sales rep too. No server change: `receive_return` already accepts an active admin or sales rep and refuses every other role, and row security already lets both read every return and its lines.
- **Who may act.** Admin or sales rep, on any approved return they can open. The screen's other steps (approve, reject, cancel, issue credit) stay admin-only.
- **Server checks unchanged.** The actor is the signed-in user; the return must be approved; the same request twice restocks once. A sales rep is still refused when the return would be priced from an invoice they cannot read, and sees the existing plain message for that.
- **Undo.** Revert the screen change. A return already received stays received; an admin can cancel it to take the stock back out, unless that stock has since been used or a stock split blocks it.

## Proof cases

1. Screen: a sales rep sees only Receive & Restock, and only on an approved return; a driver or office user sees no step; an admin sees what they saw before.
2. Screen: a sales rep's click sends `receive_return` with their own id.
3. Real database, each call as the `authenticated` role: a sales rep's receive adds the stock once and a repeat changes nothing; driver, applicator, entity recipient and office are refused with nothing changed.

## Open business decisions

None.
