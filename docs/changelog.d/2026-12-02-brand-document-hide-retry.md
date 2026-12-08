## 2026-12-02 - Refuse brand document create retries after a hide

An old create request now tells the admin to reload the brand if an admin has since hidden a link at the same normalized web address. Product Detail reloads the brand and its links. The Setup workbook requires a fresh preview before saving again. An intentional save with a fresh request key still works.
