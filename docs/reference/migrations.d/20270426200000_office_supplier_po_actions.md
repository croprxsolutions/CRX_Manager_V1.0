**LOCAL CANDIDATE — NOT APPLIED.** `20270426200000_office_supplier_po_actions.sql` (SQL sha256: `138a22cf887795166b5bf6d46a96931cb99148f6956013f7362ca53459a437ba`). Allows active Office staff to read supplier PO headers and non-cost lines, submit eligible drafts, and cancel eligible POs. Tested locally with no live application.

Mason confirmed Office may read PO notes and cancellation reasons, including dollar amounts entered there. Dedicated cost columns remain unavailable to Office.

Apply only after `20270405130000_m8_office_role`, `20270423233000_office_reads_customer_prep_card`, and `20270103180000_po_close_short`, after checking later migrations and the current deployment high-water. Apply the whole file as one transaction and stop on any preflight or postflight drift. Do not apply to production from this workflow.

The local database checks used separate rep and Office identities. The Office user submitted and cancelled a rep-owned order. A repeated submission left the stock balance unchanged and cost reads were refused. The real-schema prover checks Office cancellation refusals for missing, actively billed, part-received, fully received and closed-short POs. The separate screen change must pass its own release checks. Run the durable real-schema prover on the final delivery commit.

The local rollback test ran against the forward change with a transaction-scoped migration ledger fixture. It restored the original function definitions and removed Office from both read policies. Aborting the test transaction left the forward change in place. The rollback does not edit the ledger. Reconcile its original entry through the apply gate before any later reapplication. After a live application, verify the paired submit and cancel entries against the installed definitions, then remove the obsolete pre-change entries from the database invariant list in a reviewed follow-up.

To roll back, revert the Office screen first, then run `scripts/smoke/office-supplier-po-actions-reverse.sql` as one transaction. Run the M8 Office reverse only after this rollback. Office-created PO and activity records remain valid.

Rollback sha256: `f3ed5f353180f449b35d2043fee16c6c5b2ad251a49b2f688295f5f59113e133`.
