## 2026-12-22 — Any rep may email any quote, but only its sent version; statements are office and admin only

**Decision (Mason, 2026-12-22, message to the team):** "Quotes: any rep may email any quote, including another rep's. Please still make sure it's a version that was really sent from the quote screen, with the PDF made by the server. Statements: office and admin only. Reps should not be able to send them."
**Why:** closes KI-208 without limiting reps who cover each other's growers, and keeps statements, which carry money, with billing staff.
**What this forbids/implies:** `send-email` refuses a quote email that does not name the quote's latest frozen version (`quote_versions`), and refuses statement emails from sales reps. This replaces the 2026-11-05 answer that reps may send statements (reps still send invoices). The server-drawn quote PDF is the next step of `docs/plans/2026-12-22-customer-email-pdfs-server-side.md`.
