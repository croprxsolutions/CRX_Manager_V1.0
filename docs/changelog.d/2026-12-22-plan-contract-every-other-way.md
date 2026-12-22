## 2026-12-22 - Plan contract lists every other way to change a record

Before a rule about who may change a record is built, `plan-contract` now asks for every other function, screen and direct
grant that can make the same change, and how each treats deleted records, repeated requests and access removed mid-wait.
PR #4301 needed four database review runs because its plan covered one path only (retro, Mason 2026-12-22). Planning text
only: no guard, gate or app behavior changes.
