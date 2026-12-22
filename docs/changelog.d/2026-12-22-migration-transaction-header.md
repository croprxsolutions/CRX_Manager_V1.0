## 2026-12-22 - New migrations start with a one-transaction header

The `create-migration` instructions now give the header Taha asked for on #4364 and #4368: a 5-second `lock_timeout` and a marker that refuses to run the file outside one transaction. Of the 40 newest migrations on staging, 16 lacked at least part of it. Instructions only: no new check blocks a migration without it (Mason, 2026-12-22).
