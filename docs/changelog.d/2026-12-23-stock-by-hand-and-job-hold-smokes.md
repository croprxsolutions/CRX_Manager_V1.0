## 2026-12-23 - Two database tests for adding stock by hand and holding stock for a spray job

Two new rolled-back smoke chains: `manual_stock_add_limits` and `job_stock_reserve_limits`. No test that runs today called these two actions. The chains state who may use each one, what it refuses, and the exact stock, stock log and holds left afterward. Each of 33 rules was removed on purpose in a throwaway database and a chain stopped every time. Tests only: no app or database change.
