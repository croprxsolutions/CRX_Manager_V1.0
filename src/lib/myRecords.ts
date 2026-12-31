/**
 * "Mine" on the Quotes and Orders lists: a record is a sales rep's own when the rep is its salesman, created
 * it, or owns its customer (the customer's assigned sales rep). A view filter only, never a permission:
 * under "All" every rep still sees every record, as before.
 */
export function isMyRecord(
  record: { salesman_id?: string | null; created_by?: string | null },
  customerRepId: string | null | undefined,
  userId: string,
): boolean {
  return record.salesman_id === userId || record.created_by === userId || customerRepId === userId;
}

/**
 * An invoice under a sales rep's own name: the rep is its salesperson, or it has none and the rep created it.
 * The server's rule for a rep changing an invoice (INVOICE_SCOPE_DENIED); the screen only mirrors it.
 */
export function isUnderOwnName(
  invoice: { salesman_id?: string | null; created_by?: string | null },
  userId: string | null | undefined,
): boolean {
  if (!userId || invoice.salesman_id === undefined) return false; // salesperson not loaded: do not guess
  return invoice.salesman_id ? invoice.salesman_id === userId : invoice.created_by === userId;
}

/**
 * Who may change a blend ticket: an admin, its salesperson, or (when it names none) the rep who entered it.
 * A ticket an admin entered with no salesperson is open to every rep (Mason, 2026-12-22).
 * The server's rule (SALESMAN_SCOPE_DENIED); the screen only mirrors it. When the role of the person who
 * entered the ticket is not loaded, this does not guess: it says yes and the server decides.
 */
export function canChangeBlendTicket(
  ticket: { salesman_id?: string | null; uploaded_by?: string | null },
  enteredByRole: string | null | undefined,
  user: { id?: string | null; role?: string | null },
): boolean {
  if (user.role === 'admin') return true;
  if (ticket.salesman_id) return ticket.salesman_id === user.id;
  if (!ticket.uploaded_by || ticket.uploaded_by === user.id) return true;
  return !enteredByRole || enteredByRole === 'admin';
}

/** What says whose a spray job is, as read from the job and its booking. */
export interface JobOwnerFacts {
  id: string;
  created_by: string | null;
  quote_id: string | null;
  quote: { salesman_id: string | null } | null;
}

/** The rep a spray job belongs to: its booking's rep, else whoever created it. The server's rule for Start and Complete. */
export function jobOwnerId(job: JobOwnerFacts): string | null {
  return (job.quote_id ? job.quote?.salesman_id : job.created_by) ?? null;
}

/** The jobs in a set that belong to other reps, and those reps' names in order. */
export interface OtherRepJobs {
  jobIds: string[];
  names: string[];
}

/**
 * Which of these jobs belong to another active sales rep (Mason, 2026-12-25: any rep may change a job, but warn them).
 * For a warning only, never a permission. A blank owner, an office-made job, a rep who has left or an owner that was
 * not read counts as nobody's, so nothing is said about it.
 */
export function otherRepJobs(
  jobs: JobOwnerFacts[],
  staff: { id: string | null; full_name: string | null; role: string | null; is_active: boolean | null }[],
  userId: string,
): OtherRepJobs {
  const reps = new Map(staff
    .filter((person) => person.role === 'sales_rep' && person.is_active && person.id !== userId)
    .map((person) => [person.id, person.full_name?.trim() || 'another rep']));
  const theirs = jobs.filter((job) => reps.has(jobOwnerId(job)));
  return {
    jobIds: theirs.map((job) => job.id),
    names: [...new Set(theirs.map((job) => reps.get(jobOwnerId(job)) ?? 'another rep'))].sort((a, b) => a.localeCompare(b)),
  };
}
