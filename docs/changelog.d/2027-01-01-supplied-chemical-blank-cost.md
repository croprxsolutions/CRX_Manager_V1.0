## 2027-01-01 - A customer-supplied chemical with no catalog cost saves with its cost blank

On an ordinary job, an admin could not save a customer-supplied chemical whose product has no catalog cost ("its cost is blank"). The line now saves, at $0, as it already did for a sales rep. It counts for nothing while the customer supplies it.

When an admin un-ticks Customer supplied on a line with no cost, the cost box goes blank and Save asks for a cost. When a sales rep does, the save now takes the catalog cost: `20270507230000_job_cost_skips_supplied_zero` stops `save_job` from keeping the $0 the line was saved at while the customer supplied it. Costs above $0, costs an admin types, and batch jobs are unchanged. No saved job is changed.
