## 2026-12-04 — Optional product MSRP in Product Detail and workbooks

Admins can set or clear a saved product’s MSRP per inventory unit on Product Detail or in the Product Setup Workbook. Product Detail sends MSRP only when the admin changes its value. Older Setup workbooks ask for a fresh download.

New pricing workbooks show MSRP in a locked reference column. Uploads accept earlier pricing layouts and ignore MSRP edits. The internal PDF and CSV show MSRP after Cost, and product history shows it in dollars. Import Products refuses MSRP columns. The Customer Sales Sheet continues to show the customer’s own price.

Local app tests exercise details saves, workbook files and preview payloads, export columns, history display, and import refusal. The app depends on the separate MSRP migration. Database-backed walkthroughs require a local migrated database.
