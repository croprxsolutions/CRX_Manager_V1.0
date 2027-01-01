## 2027-01-01 - A customer-supplied chemical with no catalog cost saves with its cost blank

On an ordinary job, an admin could not save a customer-supplied chemical whose product has no catalog cost ("its cost is blank"). The line now saves, at $0, as it already did for a sales rep. It counts for nothing while the customer supplies it.

When an admin un-ticks Customer supplied on a line with no cost, the cost box goes blank and Save asks for a cost, so a line CRX supplies is not billed at a $0 cost by accident. Batch jobs are unchanged. No database change.
