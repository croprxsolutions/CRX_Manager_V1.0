/**
 * The acres sprayed on each field, as Job Detail's Complete Job form reads, suggests and checks them (#3269).
 * Contract: docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md. complete_job files, draws stock and bills
 * these acres; without them it falls back to the plan. Where logged passes differ from the plan the box starts blank and
 * the person chooses.
 */
import { supabase } from '../../lib/db';
import { parseLocalDate, todayInBusinessTz } from '../../lib/dateUtils';
import { PAGE_SIZE } from '../../lib/pagedRead';

/** Acres are compared and added as whole numbers at 40 decimals, so 0.1 + 0.2 is 0.3 and nothing is rounded. */
const DECIMALS = 40;
const ACRES_TEXT = /^(\d{1,7}(\.\d{1,40})?|\.\d{1,40})$/;

type Num = number | string | null | undefined;

interface FieldRead {
  field_id: string;
  acres_to_treat: Num;
  sort_order: number | null;
  field: { field_name: string | null; total_acres: Num; override_acres: Num; measured_acres: Num; customer: { farm_name: string | null } | null } | null;
}
interface PassRead {
  id: string;
  application_date: string | null;
  applied_acres: Num;
  job_applied_record_fields: Array<{ field_id: string | null; applied_acres: Num }> | null;
}
interface JobRead {
  status: string;
  updated_at: string;
  customer_id: string | null;
  customer: { farm_name: string | null } | null;
  application_service_id: string | null;
  applicator_id: string | null;
  ground_crew_id: string | null;
  vehicle_id: string | null;
  total_acres: Num;
  job_date: string | null;
  notes: string | null;
  season: number | null;
  carrier_rate_gpa: Num;
  /** The two billing settings are left out of an applicator's read. */
  application_service_bills_customer?: boolean | null;
  application_service_vendor_id?: string | null;
  job_fields: FieldRead[] | null;
  /** An applicator's come from the crew view, without prices. */
  job_chemicals?: Array<{ id: string; quantity: Num }> | null;
  job_field_shares?: Array<{ id: string }> | null;
  job_location_dispatches: Array<{ id: string }> | null;
  job_applied_records: PassRead[] | null;
  applied_info: { actual_start_time: string | null } | Array<{ actual_start_time: string | null }> | null;
}

export interface CompletionField {
  fieldId: string;
  name: string;
  planned: number;
  /** Acres logged for this field, or null when no pass names it. */
  logged: number | null;
  passCount: number;
  /** The largest size the app knows, as complete_job checks it; 0 means no known size. */
  size: number;
  /** The same three as stored, every decimal: what is compared and filled in. The numbers above are for showing. */
  exact: { planned: string; logged: string | null; size: string };
}

export interface CompletionReview {
  status: string;
  /** The job's version: every office save moves it, a print does not. */
  updatedAt: string;
  customerName: string | null;
  /** The day the job was started: what the spray record is filed under unless another date is sent. */
  startedOn: string | null;
  /** Days with acres logged, oldest first. An entry holding only weather is not a day of spraying. */
  passDates: string[];
  jobDate: string | null;
  suggestedDate: string;
  fields: CompletionField[];
  /** A line with an amount: the server then refuses 0 acres on every field even when the plan is 0. */
  hasProduct: boolean;
  hasPasses: boolean;
  /** Logged acres that belong to no field on the job now. */
  unassigned: number;
  loggedTotal: number;
  /** The same to the last decimal, for comparing. */
  loggedExact: string;
  plannedTotal: number;
  /** Everything the person is confirming against; a print stamp or status is not part of it. */
  signature: string;
  /** Who pays each field. Apart from the rest, because starting a job may write it. */
  payers: string;
}

export type TypedAcres = Record<string, string>;

// Acres are read as text: as a JSON number, 66.6666666666666667 would arrive as 66.66666666666667, more than the field has.
const fieldColumns = (customers: string) =>
  `field_id, acres_to_treat::text, sort_order, field:fields(field_name, total_acres::text, override_acres::text, measured_acres::text, customer:${customers}(farm_name))`;
const PASS_COLUMNS = 'id, application_date, applied_acres::text, job_applied_record_fields(field_id, applied_acres::text)';
const JOB_COLUMNS = `status, updated_at, customer_id, application_service_id, applicator_id, ground_crew_id, vehicle_id,
  total_acres::text, job_date, notes, season, carrier_rate_gpa, application_service_bills_customer, application_service_vendor_id, customer:customers(farm_name),
  job_fields(${fieldColumns('customers')}),
  job_chemicals(id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied),
  job_field_shares(id, field_id, customer_id, split_pct, is_primary),
  job_location_dispatches(id, job_field_id, applicator_id, crew_id, dispatch_status),
  job_applied_records(${PASS_COLUMNS}),
  applied_info:job_applied_info(actual_start_time)`;
/** What crew may read: no prices, share percentages or billing settings. The version still catches a change to those. */
const JOB_CREW_COLUMNS = `status, updated_at, customer_id, application_service_id, applicator_id, ground_crew_id, vehicle_id,
  total_acres::text, job_date, notes, season, carrier_rate_gpa, customer:customers_crew(farm_name),
  job_fields(${fieldColumns('customers_crew')}),
  job_location_dispatches(id, job_field_id, applicator_id, crew_id, dispatch_status),
  job_applied_records(${PASS_COLUMNS}),
  applied_info:job_applied_info(actual_start_time)`;

/** The job could not be read, or holds a number that is not an acreage: never treated as "nothing to enter". */
export class CompletionAcresUnreadableError extends Error {}
/** No row came back: cancelled, deleted or given to someone else since the page opened. */
export class CompletionJobGoneError extends CompletionAcresUnreadableError {}

/** A stored number that is not a real acreage, or cannot be read to the last decimal, stops the form instead of being guessed. */
function units(value: Num): bigint {
  const n = Number(value ?? 0);
  const [, whole = '', decimals = '', exponent = '0'] = /^(\d*)(?:\.(\d*?)0*)?(?:e([+-]\d+))?$/.exec(String(value ?? 0)) ?? [];
  const shift = DECIMALS - decimals.length + Number(exponent);
  if (!(n >= 0 && n < 1e12) || (n > 0 && !(whole || decimals)) || shift < 0) {
    throw new CompletionAcresUnreadableError("This job has acres that are not a number of 0 or more. Correct the job's acres, then complete it.");
  }
  return BigInt(`${whole}${decimals}` || '0') * 10n ** BigInt(shift);
}
/** Plain digits, never "1e-7". */
const acresText = (u: bigint) => {
  const digits = u.toString().padStart(DECIMALS + 1, '0');
  return `${digits.slice(0, -DECIMALS)}.${digits.slice(-DECIMALS)}`.replace(/\.?0+$/, '');
};
const acres = (u: bigint) => Number(acresText(u));
const showDay = (day: string) => parseLocalDate(day).toLocaleDateString('en-US');
const largest = (list: bigint[]) => list.reduce((a, b) => (b > a ? b : a), 0n);
/** A field size only caps the box; the server ignores a bad one when a good one exists, so this does too. */
const sizeUnits = (value: Num) => (Number(value) > 0 && Number(value) < 1e12 ? units(value) : 0n);

/** Two fields can share a name; the farm, then the order on the job, tells them apart in the form and the confirm box. */
function fieldLabels(rows: FieldRead[]): string[] {
  const names = rows.map((r) => r.field?.field_name?.trim() || 'Field');
  const repeated = (list: string[], label: string) => list.filter((other) => other.toLowerCase() === label.toLowerCase()).length > 1;
  const withFarm = names.map((name, i) => {
    const farm = rows[i].field?.customer?.farm_name;
    return repeated(names, name) && farm ? `${name} (${farm})` : name;
  });
  return withFarm.map((label, i) => (repeated(withFarm, label) ? `${label}, field ${i + 1} of ${rows.length}` : label));
}

export function formatCompletionAcres(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 17 });
}

/** Logged acres and the number of passes per field on the job, and the acres that belong to none of them. */
function tallyPasses(rows: FieldRead[], passes: PassRead[]) {
  const onJob = new Set(rows.map((r) => r.field_id));
  const logged = new Map<string, bigint>();
  const passCount = new Map<string, number>();
  let unassigned = 0n;
  for (const pass of passes) {
    const lines = pass.job_applied_record_fields ?? [];
    // A pass with field lines counts by its lines, as the page's own Applied total does.
    if (lines.length === 0) unassigned += units(pass.applied_acres);
    for (const line of lines) {
      if (line.field_id && onJob.has(line.field_id)) {
        logged.set(line.field_id, (logged.get(line.field_id) ?? 0n) + units(line.applied_acres));
        passCount.set(line.field_id, (passCount.get(line.field_id) ?? 0) + 1);
      } else unassigned += units(line.applied_acres);
    }
  }
  // One field and passes that name no other field: a typed total can only be that field.
  const namesOtherField = passes.some((p) => (p.job_applied_record_fields ?? []).some((l) => !l.field_id || !onJob.has(l.field_id)));
  // A total of 0 with no field line is what an entry holding only weather saves, so it says nothing about acres.
  const anyAcres = unassigned > 0n || logged.size > 0;
  if (rows.length === 1 && anyAcres && !namesOtherField) {
    logged.set(rows[0].field_id, (logged.get(rows[0].field_id) ?? 0n) + unassigned);
    passCount.set(rows[0].field_id, passes.filter((p) => p.job_applied_record_fields?.length || Number(p.applied_acres) > 0).length);
    unassigned = 0n;
  }
  return { logged, passCount, unassigned };
}

function sprayDates(job: JobRead, passes: PassRead[]) {
  const today = todayInBusinessTz();
  const start = (Array.isArray(job.applied_info) ? job.applied_info[0] : job.applied_info)?.actual_start_time;
  const startedOn = start ? todayInBusinessTz(new Date(start)) : null;
  // By its lines when it has any, as tallyPasses counts it.
  const sprayed = (p: PassRead) => (p.job_applied_record_fields?.length ? p.job_applied_record_fields : [p]).some((l) => units(l.applied_acres) > 0n);
  const passDates = [...new Set(passes.flatMap((p) => (p.application_date && sprayed(p) ? [p.application_date] : [])))].sort();
  const pastDay = [passDates[0], job.job_date].find((day) => day && day <= today);
  // Never started: the first day someone logged spraying, else the day it was planned for.
  return { startedOn, passDates, jobDate: job.job_date, suggestedDate: startedOn ?? pastDay ?? today };
}

/** The API cuts a list off at its row limit without saying so. A field nobody saw must not be filed. */
function refuseCutOffLists(job: JobRead) {
  const lists = [job.job_fields, job.job_chemicals, job.job_field_shares, job.job_location_dispatches, job.job_applied_records,
    ...(job.job_applied_records ?? []).map((p) => p.job_applied_record_fields)];
  if (lists.some((list) => (list?.length ?? 0) >= PAGE_SIZE)) {
    throw new CompletionAcresUnreadableError('This job has more fields, products or log entries than this form can check at once, so it cannot be completed here. Split the fields into smaller jobs.');
  }
}

function buildReview(job: JobRead): CompletionReview {
  refuseCutOffLists(job);
  const rows = [...(job.job_fields ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.field_id.localeCompare(b.field_id));
  const passes = [...(job.job_applied_records ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  units(job.total_acres); // a header the server would refuse stops here, before Start
  const { logged, passCount, unassigned } = tallyPasses(rows, passes);
  const labels = fieldLabels(rows);
  const fields = rows.map((r, i) => {
    const planned = units(r.acres_to_treat ?? r.field?.total_acres);
    const known = logged.get(r.field_id);
    const size = largest([planned, sizeUnits(r.field?.override_acres), sizeUnits(r.field?.measured_acres), sizeUnits(r.field?.total_acres)]);
    return {
      fieldId: r.field_id,
      name: labels[i],
      planned: acres(planned),
      logged: known === undefined ? null : acres(known),
      passCount: passCount.get(r.field_id) ?? 0,
      size: acres(size),
      exact: { planned: acresText(planned), logged: known === undefined ? null : acresText(known), size: acresText(size) },
    };
  });
  const loggedUnits = unassigned + fields.reduce((sum, f) => sum + units(f.exact.logged), 0n);
  const byId = <T extends { id: string }>(list: T[] | null | undefined) => [...(list ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  return {
    status: job.status,
    updatedAt: job.updated_at,
    customerName: job.customer?.farm_name ?? null,
    ...sprayDates(job, passes),
    fields,
    hasProduct: (job.job_chemicals ?? []).some((c) => Number(c.quantity) > 0),
    hasPasses: passes.length > 0,
    unassigned: acres(unassigned),
    loggedTotal: acres(loggedUnits),
    loggedExact: acresText(loggedUnits),
    plannedTotal: acres(fields.reduce((sum, f) => sum + units(f.exact.planned), 0n)),
    signature: JSON.stringify([
      job.customer_id, job.application_service_id, job.applicator_id, job.ground_crew_id, job.vehicle_id, job.total_acres, fields,
      job.job_date, job.notes, job.season, job.carrier_rate_gpa, job.application_service_bills_customer, job.application_service_vendor_id,
      byId(job.job_chemicals), byId(job.job_location_dispatches),
      passes.map((p) => [p.id, p.application_date, p.applied_acres, [...(p.job_applied_record_fields ?? [])]
        .sort((a, b) => String(a.field_id).localeCompare(String(b.field_id))).map((l) => [l.field_id, l.applied_acres])]),
    ]),
    payers: JSON.stringify(byId(job.job_field_shares)),
  };
}

/**
 * The job, its fields and its passes in one select, so they belong together. An applicator reads the crew views; their
 * products and payers are read after the job, so a change in between leaves an older version, which the server refuses.
 */
export async function readCompletionReview(jobId: string, office: boolean): Promise<CompletionReview> {
  const query = office
    ? supabase.from('jobs').select(JOB_COLUMNS)
    : supabase.from('jobs_crew').select(JOB_CREW_COLUMNS);
  const { data, error } = await query.eq('id', jobId).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!data) throw new CompletionJobGoneError('This job can no longer be opened here. It may have been cancelled or given to someone else.');
  const job = data as unknown as JobRead;
  if (office) return buildReview(job);
  const [chemicals, shares] = await Promise.all([
    supabase.from('job_chemicals_crew').select('id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied').eq('job_id', jobId),
    supabase.from('job_field_shares_crew').select('id, field_id, customer_id, is_primary').eq('job_id', jobId),
  ]);
  if (chemicals.error) throw chemicals.error;
  if (shares.error) throw shares.error;
  return buildReview({
    ...job,
    job_chemicals: chemicals.data as unknown as JobRead['job_chemicals'],
    job_field_shares: shares.data as unknown as JobRead['job_field_shares'],
  });
}

/** The logged acres that are clear enough to offer: tied to a field and within its plan. */
export function loggedAcres(review: CompletionReview): TypedAcres {
  if (review.unassigned > 0) return {};
  return Object.fromEntries(review.fields.flatMap(({ fieldId, exact }) =>
    (exact.logged !== null && units(exact.logged) <= units(exact.planned) ? [[fieldId, exact.logged]] : [])));
}

/**
 * What each box starts at: the plan, unless passes are logged that do not agree with it. Then it starts blank and the
 * person types the acres or taps "Use logged acres": the log never becomes the bill by itself (Mason, 2026-12-23).
 */
export function suggestAcres(review: CompletionReview): TypedAcres {
  const agrees = (f: CompletionField) => !review.hasPasses || (review.unassigned === 0 && f.exact.logged === f.exact.planned);
  return Object.fromEntries(review.fields.map((f) => [f.fieldId, agrees(f) ? f.exact.planned : '']));
}

export interface CheckedAcres {
  /** By field id; the '' key holds a message about the whole job. */
  errors: Record<string, string>;
  payload: Array<{ field_id: string; acres_applied: string }>;
  total: number;
  /** The same to the last decimal, for comparing. */
  totalExact: string;
}

export function checkAcres(review: CompletionReview, typed: TypedAcres): CheckedAcres {
  const errors: Record<string, string> = {};
  const payload: CheckedAcres['payload'] = [];
  let total = 0n;
  for (const f of review.fields) {
    const text = (typed[f.fieldId] ?? '').trim();
    if (!text) { errors[f.fieldId] = `Enter the acres sprayed on ${f.name}. Enter 0 if it was not sprayed.`; continue; }
    if (!ACRES_TEXT.test(text)) { errors[f.fieldId] = `Acres sprayed on ${f.name} must be a plain number, such as 30 or 30.5.`; continue; }
    const value = units(text);
    if (f.size > 0 && value > units(f.exact.size)) {
      errors[f.fieldId] = `${text} acres is more than ${f.name} has (${f.exact.size}). Check the number.`;
      continue;
    }
    total += value;
    payload.push({ field_id: f.fieldId, acres_applied: text });
  }
  if (review.fields.length > 0 && review.plannedTotal === 0 && review.hasProduct) {
    // The server scales each product by sprayed / planned acres over the whole job. With a plan of 0 it cannot, and would
    // draw and bill the full typed amount. One field planned at 0 beside a planned one is fine: the job has a plan.
    errors[''] = "This job has product amounts but no planned acres, so stock and the bill cannot follow the acres sprayed. Enter the planned acres on the job's fields first (an applicator can ask the office). If nothing was sprayed, cancel the job instead.";
  } else if (Object.keys(errors).length === 0 && review.fields.length > 0 && total === 0n && review.plannedTotal > 0) {
    errors[''] = 'Every field has 0 acres sprayed. Enter the acres sprayed, or cancel the job instead.';
  }
  return { errors, payload, total: acres(total), totalExact: acresText(total) };
}

/** Worth a second look, never a stop. */
export function acresNotes(review: CompletionReview, typed: TypedAcres): Record<string, string> {
  const notes: Record<string, string> = {};
  for (const f of review.fields) {
    const text = (typed[f.fieldId] ?? '').trim();
    if (!ACRES_TEXT.test(text)) {
      if (!text && units(f.exact.logged) > units(f.exact.planned)) notes[f.fieldId] = 'More acres are logged than planned. Enter the acres to bill.';
      continue;
    }
    const value = units(text);
    const said = [
      f.logged !== null && value !== units(f.exact.logged) ? `The log says ${formatCompletionAcres(f.logged)} acres.` : '',
      value > units(f.exact.planned) ? 'More than planned.' : '',
    ].filter(Boolean).join(' ');
    if (said) notes[f.fieldId] = said;
  }
  return notes;
}

/** The confirm box: every field, then the total stock and the bill will use. */
export function confirmAcresMessage(review: CompletionReview, checked: CheckedAcres, sprayedOn: string): string {
  const day = `Date sprayed: ${showDay(sprayedOn)}.`;
  if (review.fields.length === 0) {
    return `${day} Complete this job${review.customerName ? ` for ${review.customerName}` : ''}? This will deduct inventory and create application records.`;
  }
  const each = checked.payload.map((p, i) => `${review.fields[i].name}: ${p.acres_applied}`).join('; ');
  const short = review.hasPasses && units(checked.totalExact) < units(review.loggedExact);
  return `${day} Acres sprayed${review.customerName ? ` for ${review.customerName}` : ''}: ${each}. Total ${short ? checked.totalExact : formatCompletionAcres(checked.total)} of ${formatCompletionAcres(review.plannedTotal)} planned acres.${short ? ` This is less than the ${review.loggedExact} acres logged.` : ''} `
    + 'The spray record, stock and bill will use these acres. Complete this job?';
}

/** The date and acres part of complete_job's p_applied_info. A job with no fields sends no acres, as before. */
export function completionAcresInfo(checked: CheckedAcres, review: CompletionReview, sprayedOn: string) {
  return {
    ...(checked.payload.length > 0 ? { field_acres: checked.payload, acres_confirmed: true } : {}),
    // The day only. The server works out the time with its own clock (20270504140000), so this computer's cannot matter.
    sprayed_on: sprayedOn,
    expected_job_updated_at: review.updatedAt,
  };
}

/** No spray record in this app is older; it catches a year typed as 26. */
export const EARLIEST_SPRAY_DATE = '2020-01-01';

/** The last day the box offers. The day the job was started is the server's own, so a slow computer clock must not refuse it. */
export function latestSprayDate(review: CompletionReview | null): string {
  const today = todayInBusinessTz();
  return review?.startedOn && review.startedOn > today ? review.startedOn : today;
}

/** An early word before anything is sent. The server decides what today is and refuses a later day (SPRAYED_ON_FUTURE). */
export function dateSprayedError(review: CompletionReview | null, sprayedOn: string | null): string {
  if (!sprayedOn) return 'Enter the date sprayed.';
  if (sprayedOn < EARLIEST_SPRAY_DATE) return 'Check the year of the date sprayed. Type all four digits.';
  return sprayedOn > latestSprayDate(review) ? 'The date sprayed cannot be in the future.' : '';
}

/** Worth a second look, never a stop: what the job says when it is not the date in the box. */
export function dateSprayedNote(review: CompletionReview, sprayedOn: string | null): string {
  if (!sprayedOn) return '';
  const { passDates, startedOn, jobDate } = review;
  return [
    startedOn && startedOn !== sprayedOn ? `The job was started on ${showDay(startedOn)}.` : '',
    passDates.some((day) => day !== sprayedOn) ? `Spraying is logged on ${passDates.map(showDay).join(', ')}.` : '',
    jobDate && jobDate !== sprayedOn ? `The job date is ${showDay(jobDate)}.` : '',
  ].filter(Boolean).join(' ');
}
