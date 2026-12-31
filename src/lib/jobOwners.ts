import { supabase } from './db';
import { jobOwnerId, otherRepJobs, type OtherRepJobs } from './myRecords';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';

/** Reads whose these jobs are and says which belong to another sales rep. Throws when that could not be read. */
export async function readOtherRepJobs(jobIds: string[], userId: string): Promise<OtherRepJobs> {
  const jobs = await fetchAllRowsForIds(jobIds, (ids, from, to) => pageWithList(supabase
    .from('jobs')
    .select('id, created_by, quote_id, quote:quotes!jobs_quote_id_fkey(salesman_id)', { count: 'exact' })
    .in('id', ids)
    .order('id')
    .range(from, to)));
  if (jobs.error) throw jobs.error;
  const rows = jobs.data ?? [];
  const owners = rows.map(jobOwnerId).filter((id): id is string => id !== null && id !== userId);
  if (owners.length === 0) return { jobIds: [], names: [] };
  // By id, not from an active-only picker list. Names come from the public view, never the profiles table.
  const staff = await fetchAllRowsForIds(owners, (ids, from, to) => pageWithList(supabase
    .from('profile_public_view')
    .select('id, full_name, role, is_active', { count: 'exact' })
    .in('id', ids)
    .order('id')
    .range(from, to)));
  if (staff.error) throw staff.error;
  return otherRepJobs(rows, staff.data ?? [], userId);
}
