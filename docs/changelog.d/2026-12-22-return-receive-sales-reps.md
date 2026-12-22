## 2026-12-22 - Sales reps can receive an approved return (#4359)

The Returns screen now shows "Receive & Restock" on an approved return to sales reps as well as admins, which is what the server already allowed. Approve, Reject, Cancel and Issue Credit still show to admins only. A second click while it saves does nothing, and the message says so when nothing was restocked. One receipt now writes one activity line, not two (#4404). No database change. The undo-path suite now checks receiving as every role. Decision: `docs/manual/decision-log.d/2026-12-22-return-receive-sales-reps-too.md`.
