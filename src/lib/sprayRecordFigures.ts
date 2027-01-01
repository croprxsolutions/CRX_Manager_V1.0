/**
 * What a finished job actually sprayed (#3242 audit, KI-185): the acres per field and each line's sprayed
 * quantity, from the completion record billing and stock already read. The Chemical Application Report, the
 * Chemical Summary and the applicator sheet print these, so after a partial spray they match stock and the invoice.
 */
import { supabase } from './db';
import { fetchAllRows } from './pagedRead';
import { exactRatioText, gridDecimal } from './chemCalculator';
import type { FiledApplication, FiledBatchPass, FiledProductSource, RawSheetField, RawSheetProduct } from './applicatorSheetData';

interface RecordedField {
  field_id: string | null;
  acres: number | string | null;
  field: { field_name: string; county: string | null; state: string | null } | null;
}

interface SprayRecordRow {
  id: string;
  created_at: string;
  record_number: string;
  application_date: string;
  application_time: string | null;
  applicator_id: string | null;
  applicator_name: string | null;
  sprayed_revision: number | null;
  planned_acres: number | string | null;
  job_applied_record_id: string | null;
  job_applied_record: { job_applied_record_fields: Array<{ field_id: string | null; extra_field: boolean }> } | null;
  customer_id: string | null;
  being_corrected?: boolean;
  product_data: unknown;
  application_record_fields: RecordedField[] | null;
}

type FiledProduct = Pick<RawSheetProduct, 'product_id' | 'product_name' | 'unit' | 'rate_unit' | 'epa_registration'>
  & { total_quantity: number; rate_per_acre: number };

type FiledSourceLine = { product: FiledProduct; source: FiledProductSource; split?: { crx: number; customer: number }; vendor: string | null };

interface BatchFigures {
  fields: Map<string, RawSheetField>;
  products: FiledProduct[];
  fieldPayerAcres: Array<{ fieldId: string; customerId: string | null; acres: number; filedExtra: boolean; date: string }>;
  passes: FiledBatchPass[];
}

export interface SprayedFigures {
  fieldAcres: Map<string, number>;
  /** The record's planned and sprayed acre totals: each line's sprayed quantity is its plan scaled by them. */
  plannedAcres: number | null;
  sprayedAcres: number;
  batch?: BatchFigures;
}

interface SprayedReadOptions { office?: boolean; finished?: boolean; includeBatch?: boolean }

export class SprayReportUnavailableError extends Error {}

function incompleteBatch(): Error {
  return new SprayReportUnavailableError('The filed batch spray records are incomplete or unavailable. Ask the office to verify the job before printing.');
}

function correctionOpen(): Error {
  return new SprayReportUnavailableError('A correction is open on this job. Finish it before printing the spray record.');
}

async function readFiledRecords(jobId: string): Promise<SprayRecordRow[]> {
  const { data, error } = await fetchAllRows((from, to) => supabase
    .from('application_records')
    .select(`id, created_at, record_number, application_date, application_time, applicator_id, applicator_name,
      sprayed_revision, planned_acres, job_applied_record_id, customer_id, product_data, being_corrected,
      job_applied_record:job_applied_records(job_applied_record_fields(field_id, extra_field)),
      application_record_fields(field_id, acres, field:fields(field_name, county, state))`, { count: 'exact' })
    .eq('source_type', 'job')
    .eq('source_id', jobId)
    .order('id')
    .range(from, to));
  if (error) throw error;
  return (data ?? []) as unknown as SprayRecordRow[];
}

/**
 * The days a job was sprayed, from its filed records: the job's own day, and for a field-work job the last day of each field.
 * acresByField: an ordinary job's filed acres; null when no such record says them (a field-work job, or an older record).
 */
export interface FiledSprayDays { day: string | null; byField: Map<string, string>; acresByField: Map<string, number> | null }

/**
 * An ordinary job has one completion record, picked as a field invoice's date is (20270504120000): the record that kept the
 * sprayed acres, else the older one without them. A field-work job files one per pass instead: the last one with acres is the
 * day it was completed. A removed pass has no filed record. The day is null when nothing is filed.
 */
export async function readFiledSprayDays(jobId: string): Promise<FiledSprayDays> {
  const { data: record, error } = await supabase
    .from('application_records')
    .select('application_date, application_record_fields(field_id, acres)')
    .eq('source_type', 'job')
    .eq('source_id', jobId)
    .is('job_applied_record_id', null)
    .order('sprayed_revision', { nullsFirst: false })
    .order('created_at')
    .order('id')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const byField = new Map<string, string>();
  if (record) {
    const filed = record.application_record_fields ?? [];
    const acresByField = new Map<string, number>();
    for (const { field_id, acres } of filed) if (field_id) acresByField.set(field_id, (acresByField.get(field_id) ?? 0) + Number(acres ?? 0));
    return { day: record.application_date, byField, acresByField: filed.length > 0 ? acresByField : null };
  }

  const { data: passes, error: passError } = await fetchAllRows((from, to) => supabase
    .from('application_records')
    .select('id, application_date, application_record_fields(field_id, acres)', { count: 'exact' })
    .eq('source_type', 'job')
    .eq('source_id', jobId)
    .not('job_applied_record_id', 'is', null)
    .order('id')
    .range(from, to));
  if (passError) throw passError;
  let day: string | null = null;
  for (const { application_date: date, application_record_fields: fields } of passes ?? []) {
    for (const { field_id, acres } of fields) {
      if (!(Number(acres) > 0)) continue;
      if (!day || date > day) day = date;
      if (field_id && date > (byField.get(field_id) ?? '')) byField.set(field_id, date);
    }
  }
  return { day, byField, acresByField: null };
}

/** What the grower's notice may say was sprayed: each field at its filed acres, without the fields filed at 0. */
export function fieldsAsFiled<T extends { field_id: string; acres: number | null }>({ acresByField }: FiledSprayDays, fields: T[]): T[] {
  if (!acresByField) return fields;
  return fields.map((f) => ({ ...f, acres: acresByField.get(f.field_id) ?? 0 })).filter((f) => f.acres > 0);
}

/** The last day any of these fields was sprayed, else the job's day. */
export function filedDayOfFields({ day, byField }: FiledSprayDays, fieldIds: string[]): string | null {
  return fieldIds.flatMap((id) => byField.get(id) ?? []).sort().slice(-1)[0] ?? day;
}

/** Whether the saved job still has the day and customer the page shows. A field-work job's notice names that day, and closing one no longer reloads the page. */
export async function savedJobStillShown(jobId: string, shown: { jobDate: string; customerId: string }): Promise<boolean> {
  const { data, error } = await supabase.from('jobs').select('job_date, customer_id').eq('id', jobId).maybeSingle();
  if (error) throw error;
  return data !== null && data.job_date === shown.jobDate && data.customer_id === shown.customerId;
}

/** The oldest sprayed job-level record for ordinary jobs, or all filed passes for a closed batch. */
export async function readSprayedFigures(jobId: string, options: SprayedReadOptions = {}): Promise<SprayedFigures | null> {
  return sprayedFigures(jobId, await readFiledRecords(jobId), options);
}

/** The same figures plus, for the Chemical Application Report (`withApplication`), when and by whom an ordinary job was sprayed. */
export async function readFiledSpray(
  jobId: string, { withApplication, ...options }: SprayedReadOptions & { withApplication: boolean },
): Promise<{ sprayed: SprayedFigures | null; filedApplication?: FiledApplication }> {
  const rows = await readFiledRecords(jobId);
  const sprayed = await sprayedFigures(jobId, rows, options);
  const record = jobLevelRecord(rows);
  if (!withApplication || sprayed?.batch || !record) return { sprayed };
  return { sprayed, filedApplication: { date: record.application_date, time: record.application_time?.slice(0, 5) ?? null,
    applicatorName: await filedApplicatorName(record) } };
}

/** The name saved on the record. Records older than that snapshot name only the person's id, so look that person up. */
async function filedApplicatorName(record: SprayRecordRow): Promise<string | null> {
  const saved = record.applicator_name?.trim();
  if (saved || !record.applicator_id) return saved || null;
  const { data, error } = await supabase.from('profile_public_view').select('full_name').eq('id', record.applicator_id).maybeSingle();
  if (error) throw error;
  return data?.full_name?.trim() || null;
}

/** An ordinary job's record: the oldest that kept its sprayed acres (the one billing reads), else the oldest. */
function jobLevelRecord(rows: SprayRecordRow[]): SprayRecordRow | undefined {
  const records = rows
    .filter((rec) => rec.job_applied_record_id == null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return records.find((rec) => rec.sprayed_revision != null) ?? records[0];
}

async function sprayedFigures(jobId: string, rows: SprayRecordRow[], options: SprayedReadOptions): Promise<SprayedFigures | null> {
  const { office = true, finished = false, includeBatch = true } = options;
  if (!office && finished && rows.length === 0) {
    throw new SprayReportUnavailableError('This finished job\'s spray record is not available to you. Ask the office to print it.');
  }
  const record = jobLevelRecord(rows);
  const filedPasses = rows.filter((rec) => rec.job_applied_record_id != null);
  if (includeBatch && filedPasses.length > 0) return readBatchFigures(jobId, filedPasses, office);
  if (record?.sprayed_revision != null) return jobLevelFigures(record);
  return includeBatch && (office || rows.length === 0) ? readMissingSprayRecord(jobId, office) : null;
}

interface UnfiledJob {
  stock_path: string;
  status: string;
  field_ended_unsprayed_at: string | null;
  field_job_corrections: { closed_at: string | null }[] | null;
}

async function readMissingSprayRecord(jobId: string, office: boolean): Promise<SprayedFigures | null> {
  if (!office) {
    const { data: job, error: jobError } = await supabase.from('jobs_crew').select('status').eq('id', jobId).maybeSingle();
    if (jobError) throw jobError;
    if (!job || job.status === 'completed' || job.status === 'invoiced') throw incompleteBatch();
    return null;
  }
  // With no filed record there is no row to carry the being-corrected mark, so the job is read with its corrections in
  // the same query: a Finish in between cannot pass an emptied job off as "ended unsprayed".
  const { data, error: jobError } = await supabase.from('jobs')
    .select('stock_path, status, field_ended_unsprayed_at, field_job_corrections(closed_at)').eq('id', jobId).maybeSingle();
  if (jobError) throw jobError;
  const job = data as unknown as UnfiledJob | null;
  if (job?.stock_path !== 'batch') return null;
  if ((job.field_job_corrections ?? []).some((correction) => correction.closed_at == null)) throw correctionOpen();
  if (job.field_ended_unsprayed_at) return gatherBatchFigures([]);
  if (job.status === 'completed' || job.status === 'invoiced') throw incompleteBatch();
  return null;
}

function jobLevelFigures(record: SprayRecordRow): SprayedFigures {
  const fieldAcres = new Map<string, number>();
  for (const rf of record.application_record_fields ?? []) {
    if (rf.field_id) fieldAcres.set(rf.field_id, (fieldAcres.get(rf.field_id) ?? 0) + Number(rf.acres ?? 0));
  }
  const sprayedAcres = [...fieldAcres.values()].reduce((sum, acres) => sum + acres, 0);
  return { fieldAcres, plannedAcres: record.planned_acres == null ? null : Number(record.planned_acres), sprayedAcres };
}

function filedSource(customerSupplied: unknown): FiledProductSource {
  return customerSupplied === true ? 'customer' : customerSupplied === false ? 'crx' : 'unrecorded';
}

/** Field 2.5 files one line per product; a line holding CRX stock and the grower's product carries each part. */
function mixedSplit(crx: unknown, customer: unknown): { crx: number; customer: number } {
  if (typeof crx !== 'number' || !Number.isFinite(crx) || typeof customer !== 'number' || !Number.isFinite(customer)) {
    throw incompleteBatch();
  }
  return { crx, customer };
}

function filedSourceLine(value: unknown): FiledSourceLine {
  if (!value || typeof value !== 'object') throw incompleteBatch();
  const { product_id, product_name, quantity, unit, rate_unit, rate_per_acre, epa_registration, customer_supplied, source_vendor_name,
    mixed_sources, crx_quantity, customer_quantity } = value as Record<string, unknown>;
  if (typeof product_id !== 'string' || typeof product_name !== 'string' || typeof unit !== 'string'
    || typeof rate_unit !== 'string' || typeof quantity !== 'number' || !Number.isFinite(quantity)
    || typeof rate_per_acre !== 'number' || !Number.isFinite(rate_per_acre)) throw incompleteBatch();
  const split = mixed_sources === true ? mixedSplit(crx_quantity, customer_quantity) : undefined;
  return {
    product: { product_id, product_name, unit, rate_unit, rate_per_acre, total_quantity: quantity,
      epa_registration: typeof epa_registration === 'string' ? epa_registration : null },
    source: split ? 'mixed' : filedSource(customer_supplied),
    ...(split ? { split } : {}),
    vendor: typeof source_vendor_name === 'string' ? source_vendor_name.trim() || null : null,
  };
}

function gatherBatchFigures(passes: SprayRecordRow[]): SprayedFigures {
  const fieldAcres = new Map<string, number>();
  const fields = new Map<string, RawSheetField>();
  const fieldPayerAcres: BatchFigures['fieldPayerAcres'] = [];
  const products = new Map<string, FiledProduct>();
  const filedPasses: FiledBatchPass[] = [];
  for (const pass of passes) {
    // Batch close files one legal row per pass and field.
    if (pass.application_record_fields?.length !== 1) throw incompleteBatch();
    const recordField = pass.application_record_fields[0];
    const field = filedField(recordField);
    const savedField = pass.job_applied_record?.job_applied_record_fields[0];
    if (savedField?.field_id !== field.field_id) throw incompleteBatch();
    fieldAcres.set(field.field_id, (fieldAcres.get(field.field_id) ?? 0) + field.acres);
    fields.set(field.field_id, field);
    fieldPayerAcres.push({ fieldId: field.field_id, customerId: pass.customer_id, acres: field.acres,
      filedExtra: savedField.extra_field, date: pass.application_date });
    if (!Array.isArray(pass.product_data)) throw incompleteBatch();
    const lines = pass.product_data.map(filedSourceLine);
    for (const product of combinePassProducts(lines.map((line) => line.product))) addFiledQuantity(products, product);
    filedPasses.push({ recordNumber: pass.record_number, fieldId: field.field_id, fieldName: field.field_name, acres: field.acres,
      date: pass.application_date, time: pass.application_time, applicatorName: pass.applicator_name,
      products: lines.map(({ product, source, split, vendor }) => ({ productId: product.product_id ?? null, name: product.product_name, registration: product.epa_registration,
        quantity: product.total_quantity, unit: product.unit ?? '', rate: product.rate_per_acre, rateUnit: product.rate_unit ?? '', source,
        ...(split ? { split } : {}), vendor })) });
  }
  const sprayedAcres = [...fieldAcres.values()].reduce((sum, acres) => sum + acres, 0);
  return { fieldAcres, plannedAcres: null, sprayedAcres,
    batch: { fields, fieldPayerAcres, products: [...products.values()],
      passes: filedPasses.sort((a, b) => a.date.localeCompare(b.date) || a.recordNumber.localeCompare(b.recordNumber)) } };
}

function filedProductKey(product: FiledProduct): unknown[] {
  return [product.product_id, product.epa_registration, product.unit, product.rate_unit];
}

/** The product totals of these filed passes, added up as the whole job's are. */
export function filedPassProducts(passes: FiledBatchPass[]): FiledProduct[] {
  const totals = new Map<string, FiledProduct>();
  for (const pass of passes) {
    const lines = pass.products.map((line): FiledProduct => ({ product_id: line.productId, product_name: line.name, unit: line.unit,
      rate_unit: line.rateUnit, epa_registration: line.registration, total_quantity: line.quantity, rate_per_acre: line.rate }));
    for (const product of combinePassProducts(lines)) addFiledQuantity(totals, product);
  }
  return [...totals.values()];
}

function combinePassProducts(lines: FiledProduct[]): FiledProduct[] {
  const products = new Map<string, FiledProduct>();
  for (const product of lines) {
    const key = JSON.stringify(filedProductKey(product));
    const previous = products.get(key);
    // Several sources of the same chemical on one pass contribute to its full dose.
    products.set(key, { ...product,
      total_quantity: (previous?.total_quantity ?? 0) + product.total_quantity,
      rate_per_acre: (previous?.rate_per_acre ?? 0) + product.rate_per_acre,
    });
  }
  return [...products.values()];
}

function addFiledQuantity(products: Map<string, FiledProduct>, product: FiledProduct): void {
  // Rates can differ by pass. Keep each recorded rate and measure on its own line.
  const key = JSON.stringify([...filedProductKey(product), product.product_name, product.rate_per_acre]);
  const existing = products.get(key);
  products.set(key, { ...product, total_quantity: (existing?.total_quantity ?? 0) + product.total_quantity });
}

function filedField({ field_id, acres: value, field }: RecordedField): RawSheetField {
  const acres = Number(value);
  if (!field_id || !Number.isFinite(acres) || acres <= 0) throw incompleteBatch();
  return { field_id, field_name: field?.field_name ?? 'Field', county: field?.county ?? null,
    state: field?.state ?? null, crop: null, pest: null, acres, sort_order: 0 };
}

async function readBatchFigures(jobId: string, passes: SprayRecordRow[], office: boolean): Promise<SprayedFigures> {
  // The mark comes with the rows, so a Finish between two reads can never pass old numbers off as current.
  if (passes.some((pass) => pass.being_corrected)) throw correctionOpen();
  const query = office ? supabase.from('jobs').select('applied_acres') : supabase.from('jobs_crew').select('applied_acres');
  const { data: job, error } = await query.eq('id', jobId).maybeSingle();
  if (error) throw error;
  const figures = gatherBatchFigures(passes);
  // RLS can let crew read their own records while hiding another applicator's passes.
  const expectedAcres = Number(job?.applied_acres ?? NaN);
  if (!Number.isFinite(expectedAcres) || Math.abs(expectedAcres - figures.sprayedAcres) > 0.000001) throw incompleteBatch();
  return figures;
}

/** A job field's sprayed acres when the record kept them, else its planned acres. */
export function sprayedAcres(figures: SprayedFigures | null, fieldId: string, planned: number): number {
  return figures ? figures.fieldAcres.get(fieldId) ?? 0 : planned;
}

/**
 * The crop to print for a job field. A finished or sprayed job prints only the crop saved on the job, or blank when none was
 * saved: the field's current crop may be from a later rotation (#3482). A job still to be sprayed can use the field's crop.
 */
export function reportCrop(
  saved: string | null, current: string | null | undefined, figures: SprayedFigures | null, finished: boolean,
): string | null {
  if (saved) return saved;
  return finished || figures ? null : current ?? null;
}

/**
 * Fields at their sprayed acres. A field with 0 sprayed stays listed at 0: the record shows it was not sprayed, and the
 * applicator sheet refuses to print when its field list differs from the saved job's.
 */
export function sprayedFields(figures: SprayedFigures | null, fields: RawSheetField[]): RawSheetField[] {
  if (!figures) return fields;
  // An extra-only field has no crop snapshot, even if the field appears on a later plan.
  const passes = figures.batch?.fieldPayerAcres ?? [];
  const extraOnlyIds = new Set(passes.filter((pass) => pass.filedExtra).map((pass) => pass.fieldId));
  for (const pass of passes) {
    if (!pass.filedExtra) extraOnlyIds.delete(pass.fieldId);
  }
  const planned = fields.map((f) => {
    const acres = sprayedAcres(figures, f.field_id, f.acres);
    return { ...f, crop: extraOnlyIds.has(f.field_id) ? null : f.crop, acres, ...(acres === 0 && f.acres > 0 && figures.fieldAcres.has(f.field_id) ? { notSprayed: true } : {}) };
  });
  const plannedIds = new Set(fields.map((f) => f.field_id));
  const extra = [...(figures.batch?.fields.values() ?? [])].filter((f) => !plannedIds.has(f.field_id));
  return [...planned, ...extra.sort((a, b) => a.field_name.localeCompare(b.field_name)).map((f) => ({
    ...f, recordedExtraField: true, sort_order: Number.MAX_SAFE_INTEGER, acres: figures.fieldAcres.get(f.field_id) ?? 0,
  }))];
}

export function sprayedProducts(
  figures: SprayedFigures | null,
  planned: RawSheetProduct[],
): RawSheetProduct[] {
  if (!figures?.batch) return planned.map((p) => ({ ...p, total_quantity: sprayedQuantity(figures, p.total_quantity) }));
  // Filed batches preserve the applied unit and EPA number. They do not snapshot form, REI or PHI.
  return figures.batch.products.map((p) => ({ ...p, product_form: null, rei_hours: null, phi_days: null }));
}

/** A database number as an exact decimal. Acres are summed here, so 15 digits drop the sum's binary noise. */
function exactNumber(value: number) {
  const text = String(Number(value.toPrecision(15)));
  return gridDecimal(/e/i.test(text) ? value.toFixed(12) : text);
}

/**
 * A job line's sprayed quantity: its planned quantity scaled by sprayed / planned acres, rounded to 4 places, exactly as
 * billing and stock compute it (_job_sprayed_qty_20270418): in exact decimals, so a tie rounds the same way. Not matched by line id: a later save of the job replaces
 * the line ids (Codex review on #3402).
 */
export function sprayedQuantity(figures: SprayedFigures | null, planned: number | null): number | null {
  if (!figures || planned == null || figures.plannedAcres == null) return planned;
  const { plannedAcres, sprayedAcres } = figures;
  if (sprayedAcres === plannedAcres || plannedAcres <= 0) return planned;
  const [quantity, sprayed] = [exactNumber(planned), exactNumber(sprayedAcres)];
  const exact = quantity && sprayed ? exactRatioText({ coefficient: quantity.coefficient * sprayed.coefficient,
    scale: quantity.scale + sprayed.scale }, 1, exactNumber(plannedAcres)) : null;
  return exact == null ? planned * sprayedAcres / plannedAcres : Number(exact);
}
