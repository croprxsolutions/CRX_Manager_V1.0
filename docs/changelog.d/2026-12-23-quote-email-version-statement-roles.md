## 2026-12-23 — Quote emails send only the quote's sent version; reps can no longer email statements

- The email service now refuses a quote email unless it names the quote's latest sent version, the one the quote screen saves just before it emails. A deleted quote, a quote never sent, or an older version is refused, and nothing is logged or sent. Any rep may still email any quote (Mason, 2026-12-22).
- The quote screen passes that version with the email. If the version can't be confirmed, it shows "The quote was frozen, but the email was NOT sent" instead of sending.
- Sales reps can no longer send statement emails; office and admin can (Mason, 2026-12-22). The statement screen was already limited to admin and office.
- An older open copy of the app gets a "Reload the app and send again" refusal on quote emails until it reloads.
- Takes effect for customers only after the `send-email` deploy to live, which needs Mason's approval. KI-208 is now PARTIAL: the server drawing the quote PDF itself is the next step.
