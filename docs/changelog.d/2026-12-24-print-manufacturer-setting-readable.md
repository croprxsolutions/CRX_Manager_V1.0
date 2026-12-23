## 2026-12-24 - Order printing setting reaches every staff role (T1.5)

**Database.** Migration `20270502200000_print_manufacturer_setting_readable.sql` (local candidate, not applied) lets the staff roles (sales rep, driver, applicator, office) read the one setting `print_manufacturer_on_orders`; admin already read it. Before it, a sales rep, driver, applicator or office user printing an order summary or pick list always got the manufacturer column, even after the admin turned it off in Settings. Every other setting reads exactly as before; entity-recipient logins, inactive profiles and signed-out visitors read nothing; only an admin can change it.

**Print with options.** With the Manufacturer column off for a print, the dialog no longer looks up manufacturers, so a failed lookup can no longer stop that preview or download. With the column on, a failed lookup still stops the print and offers Try again, so a PDF never prints blank manufacturers as if they were missing.

Proof: `prove-print-manufacturer-setting-readable-real-schema.mjs` in the Docker harness (red before the apply, green after, a second apply refused, the reverse script restores the old policy); `PrintOrderDialog`, `OrderDetail.printManufacturer`, `Orders.pickListShortage` and `orderPrintOptions` vitest files. No live or staging database was touched.
