## 2026-12-24 — A quote is recorded as sent before its email reaches the grower

**Severity:** HIGH. **Area:** Quotes (Email to grower), bookings, Create order. **Status:** OPEN, accepted for the 29 Dec 2026 release (decided 24 Dec 2026); fix planned right after it: a quote version counts as sent only once its email is confirmed.
**Owner:** unassigned (needs a business rule: what counts as "sent"). **Tracked:** T1.2 (Track 1 quote to order), outside review round 3, finding 1.

Email to grower works in this order: the quote's new version is recorded and the quote becomes Sent with a new
expiry date; then the PDF is built; then the email goes out. If the PDF or the email fails, the first step stays:
the quote reads Sent, its prices are locked as "the version last sent", and its expiry date has moved forward, but
the grower has received nothing.

What that affects:

- A rep who updated an expired quote to a new price and whose email then failed has a quote that looks sent. Another
  rep can open the booking and make an order at the new price, which the grower has not seen. The after-expiry price
  check added in T1.2 does not stop this, because the quote is no longer past its expiry date.
- The same is true of Mark as presented by design (no email is expected there), so this is about Email only.

This order of steps was already in place before T1.2; T1.2 did not change it. The PDF cannot simply be built first:
it prints the expiry date, and that date is worked out by the database when the version is recorded.

What T1.2 added on the screen: when the email does not go after the version was recorded, the quote shows a message
that stays ("recorded as sent, but the email did NOT go") with a button to send it again, on the page and in the
Preview & send window. When no answer came back from the email, or from recording the version, it says "we could
not confirm the email went" instead. Sending again re-uses the version already recorded. The message lives in the open page only:
it is gone after a reload, and another rep opening the quote does not see it.

Until this is fixed: after an Email to grower error, send again from the same page before doing anything else, and
check "Last emailed" in Preview & send before ordering from a quote someone else just re-sent.

Options for the fix (a business choice):

1. Record "sent" only when the email is accepted for delivery (the version is prepared first, confirmed after).
2. Keep the order of steps, and stop orders from a quote whose latest emailed version has no delivered email.
3. Keep it as it is, with the message above made lasting (stored with the quote, shown to every rep).
