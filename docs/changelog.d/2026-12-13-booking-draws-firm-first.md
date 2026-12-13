## 2026-12-13 — Orders reduce Firm stock reservations first (#3503)

A 4-gallon order against 10 Firm leaves 6 gallons set aside even when a Maybe or Just quoting pass sets the price. Duplicating a pass as Just quoting keeps the original hold and expiry unchanged. Migration `20270426120000_booking_draws_firm_first` changes the remaining-quantity calculation only. It leaves existing holds in place until the next normal refresh. Release requires review of the target differences. Job allowances (#3546) and Purchasing (#3577) remain separate.

All 12 quote-building browser cases passed locally on Docker. The order billed 4 at $12 from a Just quoting line and left 6 Firm. Partial delivery followed by Cancel Remaining and a retry left 4 of 10 Firm after 6 remained drawn. A 9-gallon job on 7 Maybe consumed the remaining 2 from Firm and left the job draw unchanged. No live verification or application.
