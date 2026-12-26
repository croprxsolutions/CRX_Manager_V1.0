## 2026-12-22 - Four small money and quote helper tests

New cases in existing test files: the customer invoice summary adds paid, prepaid, written-off and discounted amounts from both sides; a bulk quote import divides by a stock unit that is not a whole number of ounces; a price exactly at cost is flagged as near cost; and two spellings of the same amount match in either order. Each was seen failing on a deliberate break. Tests only: no app or database change.
