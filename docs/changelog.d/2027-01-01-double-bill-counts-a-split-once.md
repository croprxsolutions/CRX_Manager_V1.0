## 2027-01-01 - A job split between farms is no longer flagged as billed twice

New migration `20270507130000_double_bill_counts_a_split_once.sql` (not applied anywhere live; goes after `20270507090000`).

"Possible Double-Bill" counted each farm's invoice of one split as a bill of its own, so every correctly split job was flagged. One split now counts once. Two separate splits, an invoice beside a split, and two ordinary invoices for one job are flagged as before. A false flag already showing goes at the next check.
