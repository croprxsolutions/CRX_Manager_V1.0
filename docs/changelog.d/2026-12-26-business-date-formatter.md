## 2026-12-26 - Reuse the business-date formatter

Team Board history filters now reuse the Chicago date formatter in `todayInBusinessTz`. Each call still converts its own timestamp, including across midnight and daylight-saving changes.

In two local Chromium runs with 3,000 synthetic completed notes, changing the start date took 134–147 ms before and 5.5–5.7 ms after, measured through the update of the matching rows. Both builds returned the same notes on either side of Chicago midnight. The date utility tests cover midnight, season rollover and daylight saving.
