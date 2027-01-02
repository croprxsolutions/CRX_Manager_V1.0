import { supabase } from './db';

/** An invoice as it is saved now, for telling "already posted" from "cancelled meanwhile". */
export interface CurrentInvoice {
  id: string;
  invoice_number: string;
  status: string;
  deleted_at: string | null;
}

const POSTED = ['posted', 'overdue', 'paid'];

/**
 * The invoice, or every invoice still in its split, as saved now. Read after a post was refused or its reply was lost, and
 * before the sale page posts. Advice only: the server's version check and retry key still decide. Throws when the read fails.
 */
export async function currentInvoices(target: { invoiceGroupId?: string | null; invoiceId?: string }): Promise<CurrentInvoice[]> {
  const read = supabase.from('invoices').select('id, invoice_number, status, deleted_at');
  const { data, error } = target.invoiceGroupId
    ? await read.eq('invoice_group_id', target.invoiceGroupId)
    : await read.eq('id', target.invoiceId!);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('The invoice status read returned no list');
  const rows = data as CurrentInvoice[];
  const live = rows.filter((r) => !r.deleted_at);
  // A deleted invoice only matters when nothing of it is left: the rest of a split still posts or is refused as a whole.
  return live.length > 0 ? live : rows;
}

/**
 * Null while anything can still post, when nothing was read, or for a status this screen does not know: then the post itself
 * gives the answer. Otherwise what became of each invoice.
 */
export function settledInvoices(rows: readonly CurrentInvoice[]): { posted: CurrentInvoice[]; notPosted: string[] } | null {
  const posted: CurrentInvoice[] = [];
  const notPosted: string[] = [];
  for (const row of rows) {
    if (row.deleted_at) notPosted.push(`${row.invoice_number} was deleted, so it was not posted.`);
    else if (POSTED.includes(row.status)) posted.push(row);
    else if (row.status === 'voided' || row.status === 'cancelled') notPosted.push(`${row.invoice_number} was ${row.status}, so it was not posted.`);
    else return null;
  }
  return rows.length > 0 ? { posted, notPosted } : null;
}

/** One line for a page that shows one invoice or split, or null when it is not settled. */
export function settledText(rows: readonly CurrentInvoice[]): string | null {
  const settled = settledInvoices(rows);
  if (!settled) return null;
  const { posted, notPosted } = settled;
  const done = posted.length > 0 ? [`Already posted: ${posted.map((r) => r.invoice_number).join(', ')}.`] : [];
  return [...done, ...notPosted].join(' ');
}
