## 2027-01-01 — The crew's page sends a WPS notice to the office when it cannot tell who pays

**Decision (Mason, 2027-01-01, in chat: "Yes office prints"):** on a started job whose payer the crew's page cannot read (no split saved on the job and none in Field Setup), the WPS Notice button prints nothing and says "Ask the office to print it". Crews still print every other job.
**Why:** the field can be sold after the start. The bill stays with the farm that owned it then, and only the office's page can read which farm that is. Guessing left the farm that pays without its copy.
**What this forbids/implies:** the crew's page never prints a notice for a payer it is not sure of. It comes with `field_owner_locks_at_start` (branch `claude/field-owner-locks-3`). The same answer approves one more Sol review of that branch.
