import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { fetchAllRows, pageWithList } from '../../lib/pagedRead';

/** The fields of one job sent to the signed-in applicator, directly or through their ground crew. */
export interface SentFields {
  /** Still open: they may record here. */
  open: Set<string>;
  /** Open or finished: when this is every field, they may also mark the job done. */
  all: Set<string>;
}

/** What was sent to the signed-in applicator, by job, as the database decides it (get_dispatched_list). */
export async function loadSentFields(): Promise<Map<string, SentFields>> {
  const { data, error } = await fetchAllRows<unknown>((from, to) => pageWithList(supabaseUntyped
    .rpc('get_dispatched_list', undefined, { count: 'exact' })
    .range(from, to)));
  if (error) throw error;
  const sent = new Map<string, SentFields>();
  const rows = assertRpcResult<unknown>(data, 'get_dispatched_list') as ({ job_id?: unknown; field_id?: unknown; dispatch_status?: unknown } | null)[];
  for (const row of rows) {
    if (typeof row?.job_id !== 'string' || typeof row.field_id !== 'string') continue;
    const fields = sent.get(row.job_id) ?? { open: new Set<string>(), all: new Set<string>() };
    fields.all.add(row.field_id);
    if (row.dispatch_status === 'dispatched') fields.open.add(row.field_id);
    sent.set(row.job_id, fields);
  }
  return sent;
}
