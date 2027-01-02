## 2026-12-22 - Four database tests for sending, ordering, reopening and copying a quote

Four new rolled-back smoke chains: `quote_edit_send_guards` (who may save, send and restore, and from which copy), `quote_to_order_guards` (one order per quote, at the quoted price and cost), `quote_reopen_copy_close` (reopening, copying and closing short) and `rollover_send_guards` (next season's booking carries only what last season has left). Each was shown to fail when the rule it states is broken in a throwaway database. Tests only: no app or database change.
