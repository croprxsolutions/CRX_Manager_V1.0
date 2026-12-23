/**
 * The acres sprayed on each field, as Job Detail's Complete Job form reads, suggests and checks them (#3269).
 * Contract: docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md. complete_job files, draws stock and bills
 * these acres; without them it falls back to the plan. Logged passes are only a suggestion: where they are unclear the
 * box starts blank.
 */
import { supabase } from '../../lib/db';

/** Acres are compared and added as whole hundred-millionths, so 0.1 + 0.2 is 0.3. The database keeps every decimal. */
const SCALE = 10 ** 8;
const ACRES_TEXT = /^(\d{1,7}(\.\d{1,8})?|\.\d{1,8})$/;

type Num = number | string | null | undefined;

interface FieldRead {
  field_id: string;
  acres_to_treat: Num;
  sort_order: number | null;
  field: { field_name: string | null; total_acres: Num; override_acres: Num; measured_acres: Num } | null;
}
interface PassRead {
  id: string;
  applied_acres: Num;
  job_applied_record_fields: Array<{ field_id: string; applied_acres: Num }> | null;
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
  job_fields: FieldRead[] | null;
  job_chemicals: Array<{ id: string; quantity: Num }> | null;
  job_field_shares: Array<{ id: string }> | null;
  job_location_dispatches: Array<{ id: string }> | null;
  job_applied_records: PassRead[] | null;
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
}

export interface CompletionReview {
  /** Null when the caller cannot read the jobs row (applicators). */
  status: string | null;
  updatedAt: string | null;
  customerName: string | null;
  fields: CompletionField[];
  /** A line with an amount: the server then refuses 0 acres on every field even when the plan is 0. */
  hasProduct: boolean;
  hasPasses: boolean;
  /** Logged acres that belong to no field on the job now. */
  unassigned: number;
  loggedTotal: number;
  plannedTotal: number;
  /** Everything the person is confirming against; a print stamp or status is not part of it. */
  signature: string;
}

export type TypedAcres = Record<string, string>;

const FIELD_COLUMNS = 'field_id, acres_to_treat, sort_order, field:fields(field_name, total_acres, override_acres, measured_acres)';
const PASS_COLUMNS = 'id, applied_acres, job_applied_record_fields(field_id, applied_acres)';
const JOB_COLUMNS = `status, updated_at, customer_id, application_service_id, applicator_id, ground_crew_id, vehicle_id,
  total_acres, customer:customers(farm_name),
  job_fields(${FIELD_COLUMNS}),
  job_chemicals(id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, customer_supplied),
  job_field_shares(id, field_id, customer_id, split_pct),
  job_location_dispatches(id, job_field_id, applicator_id, crew_id, dispatch_status),
  job_applied_records(${PASS_COLUMNS})`;

/** The job's fields came back empty or unreadable: never treated as "nothing to enter". */
export class CompletionAcresUnreadableError extends Error {}

/** A stored number that is not a real acreage stops the form instead of counting as 0. */
function units(value: Num): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new CompletionAcresUnreadableError("This job has acres that are not a number of 0 or more. Correct the job's acres, then complete it.");
  // Rounded down: a plan with more decimals must not suggest a hair more than the field's size.
  return Math.floor(n * SCALE + 0.001);
}
const acres = (u: number) => u / SCALE;

export function formatCompletionAcres(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function buildReview(job: Omit<JobRead, 'status' | 'updated_at'>, status: string | null, updatedAt: string | null): CompletionReview {
  const rows = [...(job.job_fields ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.field_id.localeCompare(b.field_id));
  const onJob = new Set(rows.map((r) => r.field_id));
  const passes = [...(job.job_applied_records ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const logged = new Map<string, number>();
  const passCount = new Map<string, number>();
  let unassigned = 0;
  units(job.total_acres); // a header the server would refuse stops here, before Start
  for (const pass of passes) {
    const lines = pass.job_applied_record_fields ?? [];
    // A pass with field lines counts by its lines, as the page's own Applied total does.
    if (lines.length === 0) unassigned += units(pass.applied_acres);
    for (const line of lines) {
      if (onJob.has(line.field_id)) {
        logged.set(line.field_id, (logged.get(line.field_id) ?? 0) + units(line.applied_acres));
        passCount.set(line.field_id, (passCount.get(line.field_id) ?? 0) + 1);
      } else unassigned += units(line.applied_acres);
    }
  }
  // One field and passes that name no other field: a typed total can only be that field.
  const namesOtherField = passes.some((p) => (p.job_applied_record_fields ?? []).some((l) => !onJob.has(l.field_id)));
  if (rows.length === 1 && passes.length > 0 && !namesOtherField && (unassigned > 0 || logged.size > 0)) {
    logged.set(rows[0].field_id, (logged.get(rows[0].field_id) ?? 0) + unassigned);
    passCount.set(rows[0].field_id, passes.length);
    unassigned = 0;
  }
  const fields = rows.map((r) => {
    const planned = units(r.acres_to_treat ?? r.field?.total_acres);
    const known = logged.get(r.field_id);
    return {
      fieldId: r.field_id,
      name: r.field?.field_name || 'Field',
      planned: acres(planned),
      logged: known === undefined ? null : acres(known),
      passCount: passCount.get(r.field_id) ?? 0,
      size: acres(Math.max(planned, units(r.field?.override_acres), units(r.field?.measured_acres), units(r.field?.total_acres))),
    };
  });
  const byId = <T extends { id: string }>(list: T[] | null) => [...(list ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  return {
    status,
    updatedAt,
    customerName: job.customer?.farm_name ?? null,
    fields,
    hasProduct: (job.job_chemicals ?? []).some((c) => Number(c.quantity) > 0),
    hasPasses: passes.length > 0,
    unassigned: acres(unassigned),
    loggedTotal: acres(unassigned + fields.reduce((sum, f) => sum + units(f.logged), 0)),
    plannedTotal: acres(fields.reduce((sum, f) => sum + units(f.planned), 0)),
    signature: JSON.stringify([
      job.customer_id, job.application_service_id, job.applicator_id, job.ground_crew_id, job.vehicle_id, job.total_acres, fields,
      byId(job.job_chemicals), byId(job.job_field_shares), byId(job.job_location_dispatches),
      passes.map((p) => [p.id, p.applied_acres, [...(p.job_applied_record_fields ?? [])]
        .sort((a, b) => a.field_id.localeCompare(b.field_id)).map((l) => [l.field_id, l.applied_acres])]),
    ]),
  };
}

/**
 * Admins and sales reps read the job in one select, so its parts belong together. An applicator cannot read the jobs
 * row; they read the fields and passes, and no fields means they could not be read.
 */
export async function readCompletionReview(jobId: string, canReadJob: boolean): Promise<CompletionReview> {
  if (canReadJob) {
    const { data, error } = await supabase.from('jobs').select(JOB_COLUMNS).eq('id', jobId).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    if (!data) throw new CompletionAcresUnreadableError('This job could not be read. Reload the page.');
    const job = data as unknown as JobRead;
    return buildReview(job, job.status, job.updated_at);
  }
  const [fields, passes] = await Promise.all([
    supabase.from('job_fields').select(FIELD_COLUMNS).eq('job_id', jobId),
    supabase.from('job_applied_records').select(PASS_COLUMNS).eq('job_id', jobId),
  ]);
  if (fields.error) throw fields.error;
  if (passes.error) throw passes.error;
  if (!fields.data?.length) {
    throw new CompletionAcresUnreadableError("This job's fields could not be read here. Complete it from Field View, or ask the office.");
  }
  return buildReview({
    customer_id: null, customer: null, application_service_id: null, applicator_id: null, ground_crew_id: null, vehicle_id: null,
    total_acres: null, job_chemicals: null, job_field_shares: null, job_location_dispatches: null,
    job_fields: fields.data as unknown as FieldRead[],
    job_applied_records: passes.data as unknown as PassRead[],
  }, null, null);
}

/** What each box starts at: the plan with nothing logged, the logged acres when they are clear, else blank. */
export function suggestAcres(review: CompletionReview): TypedAcres {
  return Object.fromEntries(review.fields.map((f) => {
    if (!review.hasPasses) return [f.fieldId, String(f.planned)];
    const clear = review.unassigned === 0 && f.logged !== null && f.logged <= f.planned;
    return [f.fieldId, clear ? String(f.logged) : ''];
  }));
}

export interface CheckedAcres {
  /** By field id; the '' key holds a message about the whole job. */
  errors: Record<string, string>;
  payload: Array<{ field_id: string; acres_applied: string }>;
  total: number;
}

export function checkAcres(review: CompletionReview, typed: TypedAcres): CheckedAcres {
  const errors: Record<string, string> = {};
  const payload: CheckedAcres['payload'] = [];
  let total = 0;
  for (const f of review.fields) {
    const text = (typed[f.fieldId] ?? '').trim();
    if (!text) { errors[f.fieldId] = `Enter the acres sprayed on ${f.name}. Enter 0 if it was not sprayed.`; continue; }
    if (!ACRES_TEXT.test(text)) { errors[f.fieldId] = `Acres sprayed on ${f.name} must be a plain number, such as 30 or 30.5.`; continue; }
    const value = units(text);
    if (f.size > 0 && value > units(f.size)) {
      errors[f.fieldId] = `${text} acres is more than ${f.name} has (${formatCompletionAcres(f.size)}). Check the number.`;
      continue;
    }
    total += value;
    payload.push({ field_id: f.fieldId, acres_applied: text });
  }
  if (Object.keys(errors).length === 0 && review.fields.length > 0 && total === 0
    && (review.plannedTotal > 0 || review.hasProduct)) {
    errors[''] = 'Every field has 0 acres sprayed. Enter the acres sprayed, or cancel the job instead.';
  }
  return { errors, payload, total: acres(total) };
}

/** Worth a second look, never a stop. */
export function acresNotes(review: CompletionReview, typed: TypedAcres): Record<string, string> {
  const notes: Record<string, string> = {};
  for (const f of review.fields) {
    const text = (typed[f.fieldId] ?? '').trim();
    if (!ACRES_TEXT.test(text)) {
      if (!text && f.logged !== null && f.logged > f.planned) notes[f.fieldId] = 'More acres are logged than planned. Enter the acres to bill.';
      continue;
    }
    const value = units(text);
    if (f.logged !== null && value !== units(f.logged)) notes[f.fieldId] = `The log says ${formatCompletionAcres(f.logged)} acres.`;
    else if (value > units(f.planned)) notes[f.fieldId] = 'More than planned.';
  }
  return notes;
}

/** The confirm box: every field, then the total stock and the bill will use. */
export function confirmAcresMessage(review: CompletionReview, checked: CheckedAcres): string {
  const each = checked.payload.map((p, i) => `${review.fields[i].name}: ${p.acres_applied}`).join('; ');
  const short = review.hasPasses && units(checked.total) < units(review.loggedTotal)
    ? ` This is less than the ${formatCompletionAcres(review.loggedTotal)} acres logged.` : '';
  return `Acres sprayed${review.customerName ? ` for ${review.customerName}` : ''}: ${each}. Total ${formatCompletionAcres(checked.total)} of ${formatCompletionAcres(review.plannedTotal)} planned acres.${short} `
    + 'The spray record, stock and bill will use these acres. Complete this job?';
}

/** The acres part of complete_job's p_applied_info. A job with no fields sends none, as before. */
export function completionAcresInfo(checked: CheckedAcres, updatedAt: string | null) {
  return {
    ...(checked.payload.length > 0 ? { field_acres: checked.payload, acres_confirmed: true } : {}),
    ...(updatedAt ? { expected_job_updated_at: updatedAt } : {}),
  };
}
