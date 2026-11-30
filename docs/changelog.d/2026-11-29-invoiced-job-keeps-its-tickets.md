## 2026-11-29 - An invoiced job keeps its blend tickets

Once a job has a live invoice (the job's own, or one of its blend tickets'), none of its blend tickets can be unlinked or moved to another job, and no ticket can be added to it. Before, a ticket could leave an invoiced job and then be invoiced again for the same spray. To correct a link on a billed job, void the blocking invoice first; for a filed ticket, then Undo Filing; then change the job. A ticket marked billed stays locked to its job as before. Database only; the ticket screen shows the refusal when Save is pressed.
