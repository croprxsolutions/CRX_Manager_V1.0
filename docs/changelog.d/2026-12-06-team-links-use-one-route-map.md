## 2026-12-06 - Team Board: overdue-task links open invoices and products, and unknown links no longer break a card

Part of #2715 (quick win "use the existing entity badge links consistently and guard unexpected link types" in `docs/audits/2026-11-26-team-board-followups.md`).

What changed: the Overdue Tasks alert kept its own list of record pages, which had no invoice or product entry, so a task linked to an invoice or product showed a link that went nowhere. The alert and the record badges now share one route map (`src/components/team/entityRoutes.ts`). A link type the app does not know (an older or newer record link) shows as plain text in both places; before, the badge crashed the card and the alert showed a dead link.

Proof: a new test, `src/components/team/teamRecordLinks.test.tsx`, checks the invoice, product and purchase-order links and the unknown-type cases. Four of its five tests fail on the old code. All 102 Team Board tests pass; type check and lint are clean.

Not verified: not tried on staging in a browser.
