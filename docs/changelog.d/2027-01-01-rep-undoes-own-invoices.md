## 2027-01-01 - A sales rep unposts and sends back only their own invoices

- A sales rep can unpost an invoice, unpost a set of split invoices, or send a job's invoice back to scheduling only when it is under their own name: they are its salesperson, or it has none and they created it. Posting already worked this way (Mason, 2026-10-13). In a set, every invoice must be theirs.
- Admins are unchanged, and a rep can still do all of this on their own invoices. Once an admin gives an invoice to another rep, that rep is the one who can.
- A quote's season and creation date are now set only by the app's own quote functions.
- On the posted field invoices list, "Unpost All" explains a refused invoice in plain words instead of showing the database's code. No other screen changes. Migration `20270510100000_rep_undoes_own_invoices_only.sql` (not applied live).
