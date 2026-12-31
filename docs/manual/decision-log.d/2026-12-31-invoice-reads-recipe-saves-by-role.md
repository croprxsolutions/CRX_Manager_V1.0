## 2026-12-31 — Invoices are read, and recipes saved, by role as well as by owner

**Decision (Mason, 2026-12-25 and 2026-12-31):** drivers and applicators see no money. Invoices are read by admin, Office, and the active sales rep who created the invoice or is its salesperson. Blend recipes are saved by admin and the active sales rep who created the recipe.
**Why:** the created-by name on a record is history, not a permission, so each rule also checks the person's role.
**What this forbids/implies:** a new rule or function that reads invoices repeats the `invoices_select` test, role included. A reply that field crews receive may name an invoice but never carries an amount.
