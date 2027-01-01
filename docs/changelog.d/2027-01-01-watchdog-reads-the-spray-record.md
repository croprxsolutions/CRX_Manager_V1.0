## 2027-01-01 - The Watchdog checks jobs finished with Complete Job by what was sprayed

New migration `20270505220000_watchdog_reads_the_spray_record.sql` (not applied anywhere live; goes after `20270505200000`).

"Acre Divergence" never looked at a job finished with Complete Job that had no as-applied entries, and with entries for part of the job it compared only those. "REI Not Cleared" used the scheduled day when there were no entries, and passed over a field the entries left out. Both now also read the spray record, for a job or field without a warning: its acres, which the bill uses, and its day. Every warning of today's check stays word for word, because nobody may have typed what the record says. A warning by the record is a line of its own, and says "on the spray record". When somebody dismisses it and entries later show a real one, the real one shows.

The first check after the apply will add acre warnings, for finished jobs that were planned or sprayed for part of a field. It will also add re-entry warnings, for jobs whose record days are close though their schedules were not. Some of those will be false: the ordinary case is two jobs on one field, sprayed weeks apart and both recorded late on one day. The contract has a read-only count to run before an apply. Dismissed warnings stay dismissed. Tank jobs and the other two warnings read as before.
