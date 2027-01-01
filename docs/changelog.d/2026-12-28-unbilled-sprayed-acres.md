## 2026-12-28 — Field Invoices, Unbilled tab: the acres sprayed beside the acres planned

Screen only. No migration, and no money, stock or permission rule changed.

- A completed job's row has a "Sprayed acres" column. An ordinary job shows the record its invoice bills from; a tank-stock job adds up its
  filed passes.
- A dash means the job's records do not say, or are being corrected. The list and its buttons do not wait for this column, and
  still work if the records cannot be read; a line above the list then says so.
- "Planned $" on a job's row now reads "Planned products $", because it adds up the products only.

Tests: `UnbilledApplicationsPanel.test.tsx`. Not walked on staging.
