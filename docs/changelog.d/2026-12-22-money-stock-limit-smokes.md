## 2026-12-22 - Four database tests for payment, credit, receiving and delivery limits

Four new rolled-back smoke chains: `payment_allocation_limits`, `credit_prepay_writeoff_limits`, `receiving_adjust_hold_limits` and `delivery_return_limits`. Together they state 54 refusals (more than an invoice owes, more than was ordered or delivered, another customer's invoice, and so on) and the exact balances left after each step and its reversal. Each of the 48 database checks behind them was removed on purpose in a throwaway database and a chain failed. Tests only: no app or database change.
