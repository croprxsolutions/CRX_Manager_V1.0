import { assertRpcResult, supabase } from './db';
import { READ_LIMIT_MS, within } from './jobPostNotice';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';
import type { JobStatus } from '../types';

/** One customer's share of a single field (per-field customer share %). */
export interface ShareRow {
  field_id: string;
  customer_id: string;
  split_pct: string;
  is_primary: boolean;
  payerLabel?: string;
  /** Filled in because the field has no split anywhere: the box says so until its customer or percent is edited, or it is saved. */
  owner_filled_in?: true;
  /** Its customer or percent was set by hand since the page loaded, or a payer beside it was taken off. */
  picked?: true;
  /** The page put it there by itself, from Field Setup or the field's owner. The save then looks it up again (sharesForSave). */
  filled_in?: true;
  /** The owner filled in is the one kept for a started job, which nobody recorded at its start: a start since then saves who pays. */
  kept_owner?: true;
}

/** Who pays for a field when the job has no split saved for it. */
export interface FieldPayers {
  /** Field Setup's split; empty only when the field was read and has none. */
  setupSplit: { customer_id: string; split_pct: number; is_primary: boolean; name?: string }[];
  ownerId: string;
  ownerName: string | null;
  /** The owner is the one kept with a started job. */
  kept?: true;
  /** Its read's number, counted as reads start: of two answers for a field, the higher one is the newer. */
  order: number;
}

let readsStarted = 0;

const isId = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const farmName = (value: unknown) => (isObject(value) && typeof value.farm_name === 'string' ? value.farm_name.trim() : '') || undefined;

/** The name of a payer saved on the job, from the job's own read. "(inactive)" only when that read says so. */
export function savedPayerName(payer: unknown): string | undefined {
  const name = farmName(payer);
  return name && isObject(payer) && payer.is_active === false ? `${name} (inactive)` : name;
}

interface BoxChoice {
  value: string;
  name: string | null | undefined;
  /** Shown after the name when two choices have the same one. */
  account?: string | null;
}

/**
 * The options of one row's Field or payer box: the ordinary list, with the row's own value first and exactly once.
 * The box clears a value it has no name for, and Enter picks its first match, so without this Tab or Enter alone
 * could change who pays. Names here are only shown: they are never written into the row.
 */
export function boxOptions(listed: BoxChoice[], own: BoxChoice, noName: string): { value: string; label: string }[] {
  const choices = (own.value ? [own, ...listed.filter((choice) => choice.value !== own.value)] : listed)
    .map((choice) => ({ ...choice, name: choice.name?.trim() || noName }));
  const uses = new Map<string, number>();
  for (const { name } of choices) uses.set(name, (uses.get(name) ?? 0) + 1);
  return choices.map(({ value, name, account }) => ({ value, label: account && uses.get(name)! > 1 ? `${name} (${account})` : name }));
}

/**
 * Field Setup takes a split up to 0.01% off 100 (3 x 33.33); a job's must be 100%. The same payer takes the rest as at the start of a
 * job (_lock_job_field_owners): the main one, or the largest when the main one has no more than 0.01% itself.
 */
function filledUpTo100(split: FieldPayers['setupSplit']): FieldPayers['setupSplit'] {
  const millionths = (share: { split_pct: number }) => Math.round(share.split_pct * 1e6);
  const rest = 100e6 - split.reduce((sum, share) => sum + millionths(share), 0);
  if (split.length === 0 || rest === 0) return split;
  const taker = split.find((share) => share.is_primary && millionths(share) > 10_000)
    ?? [...split].sort((a, b) => millionths(b) - millionths(a) || (a.customer_id < b.customer_id ? -1 : 1))[0];
  return split.map((share) => (share === taker ? { ...share, split_pct: (millionths(share) + rest) / 1e6 } : share));
}

/** One field's answer, or null when it is not a whole one: a part answer must never pass for "no split". */
function parseFieldPayers(row: unknown, order: number): FieldPayers | null {
  if (!isObject(row) || !isId(row.customer_id) || !Array.isArray(row.billing_defaults)) return null;
  const setupSplit: FieldPayers['setupSplit'] = [];
  for (const share of row.billing_defaults as unknown[]) {
    if (!isObject(share) || !isId(share.customer_id) || typeof share.split_pct !== 'number'
      || !(share.split_pct > 0 && share.split_pct <= 100) || typeof share.is_primary !== 'boolean') return null;
    setupSplit.push({ customer_id: share.customer_id, split_pct: share.split_pct, is_primary: share.is_primary, name: farmName(share.payer) });
  }
  if (new Set(setupSplit.map((share) => share.customer_id)).size !== setupSplit.length) return null;
  // The database keeps every split within 0.01 of 100, so any other total is a split read in part.
  const total = setupSplit.reduce((sum, share) => sum + share.split_pct, 0);
  if (setupSplit.length > 0 && Math.abs(total - 100) > 0.010001) return null;
  return { setupSplit: filledUpTo100(setupSplit), ownerId: row.customer_id, ownerName: farmName(row.owner) ?? null, order };
}

type Farm = { ownerId: string; ownerName: string | null; kept: true };
type FarmOfField = { field_id: string; customer_id: string; customer: unknown };

async function readJobPagePayers(jobId: string) {
  const { data, error } = await supabase.rpc('get_job_page_payers', { p_job_id: jobId });
  if (error) throw error;
  return assertRpcResult<{ started: boolean; fields: FarmOfField[]; sprayed: FarmOfField[]; picked?: string[] }>(data, 'get_job_page_payers');
}

/**
 * For the office's WPS notice: whether the job is started, and the farms of a field that the page's own rows can miss. Those are the
 * ones that pay for what was sprayed there, also when the field was sold or its split changed since; and, for a field the page has no
 * payer for, the owner locked at the start.
 */
export async function readNoticeFarms(jobId: string) {
  const { started, fields, sprayed } = await within(READ_LIMIT_MS, readJobPagePayers(jobId));
  return {
    started,
    farmsOf: (fieldId: string, hasPayer: boolean) => [...sprayed, ...(hasPayer ? [] : fields)].filter((farm) => farm.field_id === fieldId).map((farm) => farm.customer_id),
    nameOf: (farmId: string) => farmName([...sprayed, ...fields].find((farm) => farm.customer_id === farmId)?.customer),
  };
}

/** The owners locked for the fields of a started job. */
async function readLockedOwners(jobId: string): Promise<Map<string, Farm>> {
  const answer = await readJobPagePayers(jobId);
  if (!answer.started) throw new Error('The job is no longer started');
  return new Map(answer.fields.map((field) => [field.field_id, { ownerId: field.customer_id, ownerName: savedPayerName(field.customer) ?? null, kept: true }]));
}

/** The fields of a completed job whose farm the office picked there (pick_completed_job_payer): that pick can still be changed. */
export async function readPickedFields(jobId: string): Promise<string[]> {
  return (await within(READ_LIMIT_MS, readJobPagePayers(jobId))).picked ?? [];
}

/** Saves the farm that pays for a field of a completed job that has no payer anywhere, or changes an earlier pick. */
export async function pickCompletedJobPayer(jobId: string, fieldId: string, customerId: string, idempotencyKey: string): Promise<void> {
  const { data, error } = await supabase.rpc('pick_completed_job_payer', {
    p_job_id: jobId, p_field_id: fieldId, p_customer_id: customerId, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  assertRpcResult(data, 'pick_completed_job_payer');
}

/**
 * Each field's owner and Field Setup split, in one read. A field missing from `payers` was not read. On a started job the owner is
 * the one locked for the field; one the job does not have yet takes the owner of now, whom the save will lock.
 */
export async function readFieldPayers(fieldIds: string[], startedJobId?: string): Promise<{ payers: Map<string, FieldPayers>; error: unknown }> {
  const payers = new Map<string, FieldPayers>();
  const order = (readsStarted += 1);
  try {
    const locked = startedJobId ? readLockedOwners(startedJobId) : new Map<string, Farm>();
    const [{ data, error }, owners] = await within(READ_LIMIT_MS, Promise.all([fetchAllRowsForIds(fieldIds, (ids, from, to) => pageWithList<unknown>(supabase
      .from('fields')
      .select('id, customer_id, owner:customers!fields_customer_id_fkey(farm_name), billing_defaults:field_billing_defaults(customer_id, split_pct, is_primary, payer:customers!field_billing_defaults_customer_id_fkey(farm_name))', { count: 'exact' })
      .in('id', ids)
      .order('id')
      .range(from, to))), locked]));
    if (error) return { payers, error };
    for (const row of data ?? []) {
      const parsed = parseFieldPayers(row, order);
      if (parsed && isObject(row) && typeof row.id === 'string') payers.set(row.id, { ...parsed, ...owners.get(row.id) });
    }
    const unread = fieldIds.filter((id) => !payers.has(id)).length;
    return { payers, error: unread > 0 ? new Error(`Field Setup billing splits not read for ${unread} job field(s)`) : null };
  } catch (error) {
    return { payers: new Map(), error };
  }
}

/** Fields paid by one customer alone. On a planned job that customer decides nothing: the start takes Field Setup's split, or the owner. */
export function paidByOne(shares: { field_id: string; split_pct: number | string }[]): string[] {
  const once = shares.filter((share) => shares.filter((other) => other.field_id === share.field_id).length === 1);
  return once.filter((share) => Math.round(Number(share.split_pct) * 100) === 10_000).map((share) => share.field_id);
}

/** The one farm saved for a field is who pays: its own row stays, and there is nothing to say about it. */
export function keepSavedRow(rows: ShareRow[], saved: ShareRow[]): ShareRow[] {
  const own = rows.length === 1 && saved.find((share) => share.field_id === rows[0].field_id && share.customer_id === rows[0].customer_id);
  return own ? [own] : rows;
}

/** Whether the office can still save this job's fields and shares. */
export const jobSplitCanChange = (status: JobStatus, deleted: boolean) => !deleted && (status === 'scheduled' || status === 'in_progress');

/** The rows a field starts with: Field Setup's split, else its owner at 100% while the job can still be saved. */
export function filledInShares(fieldId: string, payers: FieldPayers, canChange: boolean): ShareRow[] {
  if (payers.setupSplit.length > 0) {
    return payers.setupSplit.map((share) => ({
      field_id: fieldId, customer_id: share.customer_id, split_pct: share.split_pct.toString(), is_primary: share.is_primary,
      payerLabel: share.name, filled_in: true,
    }));
  }
  if (!canChange) return [];
  return [{
    field_id: fieldId, customer_id: payers.ownerId, split_pct: '100', is_primary: true,
    payerLabel: payers.ownerName ?? undefined, owner_filled_in: true, filled_in: true, ...(payers.kept && { kept_owner: true as const }),
  }];
}

/**
 * One field's rows replaced by others, in the same place and with the payers it already had in the same order, so typing
 * the old split back gives the job as it was.
 */
export function withFieldShares(all: ShareRow[], fieldId: string, rows: ShareRow[]): ShareRow[] {
  const before = all.filter((share) => share.field_id === fieldId).map((share) => share.customer_id);
  const place = (row: ShareRow) => (before.includes(row.customer_id) ? before.indexOf(row.customer_id) : before.length);
  const others = all.filter((share) => share.field_id !== fieldId);
  const at = all.findIndex((share) => share.field_id === fieldId);
  others.splice(at < 0 ? others.length : at, 0, ...[...rows].sort((a, b) => place(a) - place(b)));
  return others;
}

/** For the page's "changed" comparison: a payer's name is only shown, and how a row came there is no change of it. */
export const withoutPayerNames = (key: string, value: unknown) => (['payerLabel', 'picked', 'filled_in', 'kept_owner'].includes(key) ? undefined : value);

/**
 * The page's "changed" comparison after Try again filled in a loaded field. Only that field's rows are added, and only
 * when the comparison has the field with no rows, so nothing the office typed is ever taken as saved.
 */
export function baselineWithFilledIn(baseline: string | null, fieldId: string, rows: ShareRow[]): string | null {
  if (baseline === null) return null;
  const form = JSON.parse(baseline) as { fieldRows: { field_id: string }[]; shareRows: ShareRow[] };
  if (!form.fieldRows.some((field) => field.field_id === fieldId)
    || form.shareRows.some((share) => share.field_id === fieldId)) return baseline;
  return JSON.stringify({ ...form, shareRows: [...form.shareRows, ...rows] }, withoutPayerNames);
}

const percent = (share: ShareRow) => parseFloat(share.split_pct) || 0;

/** The rows a save sends: a payer with a share above 0. */
export const sharesToSend = (shares: ShareRow[]) => shares.filter((share) => share.field_id && share.customer_id && percent(share) > 0);

/**
 * The same rows as save_job takes them. `filled_in` says that the page put this field's payers there and nobody touched them: the save
 * then stores Field Setup's split of that moment, or the owner, and not an answer that may be from before midnight or a sale.
 */
export function sharesForSave(shares: ShareRow[]) {
  const sent = sharesToSend(shares);
  // Also by a line that is emptied, and so not sent.
  const touched = new Set([...shares.filter((share) => share.picked), ...sent.filter((share) => !share.filled_in)].map((share) => share.field_id));
  return sent.map((share) => ({
    field_id: share.field_id, customer_id: share.customer_id, split_pct: parseFloat(share.split_pct), is_primary: share.is_primary,
    filled_in: !touched.has(share.field_id),
  }));
}

export type SplitProblem = 'twice' | 'no percent' | 'no customer' | 'not 100';

function listsACustomerTwice(shares: ShareRow[]): boolean {
  const ids = shares.map((share) => share.customer_id).filter(Boolean);
  return new Set(ids).size !== ids.length;
}

/**
 * What stops a save of one field's rows, or null. A half-filled row is never dropped without a word; a wholly empty one
 * (Add customer share, nothing typed) is not sent. No rows at all is fine: Field Setup then decides.
 */
export function splitProblem(shares: ShareRow[]): SplitProblem | null {
  if (shares.length === 0) return null;
  if (listsACustomerTwice(shares)) return 'twice';
  if (shares.some((share) => share.customer_id && !(percent(share) > 0))) return 'no percent';
  if (shares.some((share) => !share.customer_id && share.split_pct.trim() !== '')) return 'no customer';
  // As save_job has it: 100.00 after rounding to hundredths. Counted in millionths, as the table stores them.
  const millionths = sharesToSend(shares).reduce((sum, share) => sum + Math.round(percent(share) * 1e6), 0);
  return Math.round(millionths / 1e4) === 10_000 ? null : 'not 100';
}

/** Said when Save is pressed. */
export function splitProblemMessage(fieldName: string, problem: SplitProblem): string {
  if (problem === 'twice') return `${fieldName} lists the same customer twice. Put their whole percent on one row, and remove the other.`;
  if (problem === 'no percent') return `${fieldName} has a customer with no percent. Enter a percent above 0, or remove that share.`;
  if (problem === 'no customer') return `${fieldName} has a percent with no customer. Pick the customer, or remove that share.`;
  return `The customer shares for ${fieldName} must total 100%.`;
}

/** Whether the payers on the page are other customers or percentages than Field Setup's. Primary alone is no difference; a
 *  customer listed twice always is one, because the job cannot be saved like that. */
export function differsFromFieldSetup(shares: ShareRow[], setupSplit: FieldPayers['setupSplit']): boolean {
  if (setupSplit.length === 0) return false;
  if (listsACustomerTwice(shares)) return true;
  // Millionths of a percent, as both tables store them.
  const left = new Map(setupSplit.map((share) => [share.customer_id, Math.round(share.split_pct * 1e6)]));
  for (const share of shares) left.set(share.customer_id, (left.get(share.customer_id) ?? 0) - Math.round(percent(share) * 1e6));
  return [...left.values()].some((difference) => difference !== 0);
}

/** The names of some of a job's fields, with the stop number where two fields share a name. */
export function namedFields(fields: { field_id: string; field_name: string }[], picked: (fieldId: string) => boolean): string[] {
  return fields.flatMap((field, i) => {
    if (!field.field_id || !picked(field.field_id)) return [];
    const name = field.field_name || 'a field';
    const shared = fields.some((other, j) => j !== i && other.field_id !== field.field_id && other.field_name === field.field_name);
    return [shared || !field.field_name ? `${name} (stop ${i + 1})` : name];
  });
}

/** Said at the top of the job, and again when Save is pressed. */
export function payersNotReadMessage(fieldNames: string[], canChange: boolean): string {
  const failed = `We couldn't load the billing split for ${fieldNames.join(', ')}.`;
  return canChange ? `${failed} Your changes are still here. Try again before saving.` : failed;
}
