## 2026-11-29 - Blend tickets: Undo Filing checks every invoice on the job (#2679, Sol rounds 10-11 redesign)

- **Fixed (HIGH):** Undo Filing only checked the job's own invoice. It now refuses while the job has any live invoice: the job's own, the invoice the job points at, or a blend invoice on any of the job's tickets. It uses the same rule as the database-only change in `20270317100000_invoiced_job_keeps_its_tickets`, which also stops a ticket leaving or joining an invoiced job by a direct edit. That change must land first.
- **Proof:** the Docker database proof now covers a sibling ticket's invoice, a pointer-only job invoice, and a direct unlink by an admin; each is refused and the filing stays. Once the invoice is voided, the undo works.
