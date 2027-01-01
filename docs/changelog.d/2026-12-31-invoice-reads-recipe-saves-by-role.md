## 2026-12-31 - Invoice reads and recipe saves follow the office roles

- Invoices are readable by admin, Office, and the sales rep who created the invoice or is its salesperson. Records linked to an invoice follow it; the ones Office could not read before (field billing sets and line shares) stay that way. The delivery completion reply names its draft invoices without amounts (Mason, 2026-12-25).
- Blend recipes and their lines are written by admin and by the sales rep who created the recipe, as the recipe save function already requires.
- Migrations `20270505040000_invoice_reads_by_role.sql` and `20270505050000_recipe_saves_by_role.sql` (not applied live). No screen changes.
