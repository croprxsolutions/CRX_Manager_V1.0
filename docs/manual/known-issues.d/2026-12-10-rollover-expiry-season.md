## 2026-12-10 — A quote rolled over to a later season expires at the end of the current season

**Severity:** MED. **Area:** Quotes / bookings (rollover, send, stock holds). **Status:** OPEN, accepted for now (Taha, 2026-12-10). **Owner:** Taha. **Tracked:** #3409 (Test 1 finding).

A quote rolled over to a later season (for example, Roll over to season 2028 in December 2026) shows "valid until 9/30/2027", and the database stores that date when the quote is sent. The send step (`_create_quote_version_owner_impl`, migration `20261029100000_booking_season_end_expiry`) sets the expiry to the rep's picked date, else `season_end_date(compute_season(today))`: the end of the season the send happens in, not the quote's own season.

The quote page and its downloaded PDF work the date out from today's season too, so they match the stored date only until the season boundary. Reopened from October 2027 on, they show 9/30/2028 while the database (and the copy emailed to the grower) still says 9/30/2027.

Stock effect: when the stored date passes, the booking-expiry job (`20270308130000`) can expire an undrawn, non-planned Firm booking with no linked job and release its stock holds before the target season's need dates.

Planned rule (after Dec 15, needs a migration): a quote expires at the end of its own season unless the rep picks a date. The screen and the PDF change with it.

**Workaround:** on a quote rolled over to a later season, the rep picks the expiry date ("Pick a date", for example the target season's Sept 30), saves the quote, then sends it.
