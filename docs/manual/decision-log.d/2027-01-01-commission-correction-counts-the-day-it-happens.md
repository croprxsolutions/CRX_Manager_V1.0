## 2027-01-01 — A commission correction counts on the day it happens

**Decision (Mason, 2027-01-01):** when a credited return, or the void of one, changes commission, the profit reports count the change in the month it happens, not back in the month of the credit it corrects.
**Why:** it is the simpler rule, and Taha chose the same on 2026-12-08. Putting each correction back into its original month kept producing errors around month changes. Example: a December 30 credit takes $80 off commission and is voided on January 2. December stays $80 lower and January shows the $80 coming back. The total is right, and what each rep has pending is the same either way.
**What this forbids/implies:** never date a commission take-back, or its correction, on a day before the one it is written on, even while the earlier month is open. A bill or credit dated later than today still counts on its own later day. Built in `20270508150000_commission_follows_credited_returns.sql`.
