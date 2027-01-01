## 2026-12-23 - Five database tests for canceling, editing, restoring, fixing and quick deliveries

Five new rolled-back smoke chains: `cancel_delivery_limits`, `edit_delivery_limits`, `quick_delivery_limits`, `restore_cancelled_delivery_limits` and `fix_delivery_limits`. No test that runs today called these five actions. The chains state who may use each one, what it refuses, and the stock, order, invoice, prepay and commission numbers left afterward. Each of 105 rules was removed on purpose in a throwaway database and a chain stopped every time. Tests only: no app or database change.
