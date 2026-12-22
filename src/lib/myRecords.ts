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
