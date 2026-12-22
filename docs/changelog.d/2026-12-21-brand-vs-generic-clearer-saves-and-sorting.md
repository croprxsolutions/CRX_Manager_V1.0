## 2026-12-21 - Brand vs Generic: clearer saves, sorting and messages

Screen only. No database, permission or price change. The page is still off for staff.

- An interrupted shared save now belongs to the person, not one sign-in. Signing back in waits for the earlier save, then reads what it stored. The saving message says what to do if it never finishes.
- A second save while one is still running, and a label or package someone else is editing, now say so. Nothing is sent twice.
- Sorting by name follows the brand name shown on the card, then its package name. Rows a sort cannot rank are listed last and counted, including a brand whose ingredient weight exceeds its approved density.
- A real difference below half a cent reads "less than $0.01", not "$0.00".
- The label strength hint says to keep a printed 2.0 as 2.0 and to enter a printed 2 without a bare decimal point. The recheck message says to accept a newer EPA label first.
- Reopening the label correction no longer shows the previous chemistry while the current one loads.
- A failed comparison read is reported to Sentry by its code only, never the server message. A refused login is not reported.
- The local walkthrough now puts a label on file before it checks printed digits, and separately checks that the page refuses them when none is on file or the link differs (#4058: the test was wrong, not the app).
