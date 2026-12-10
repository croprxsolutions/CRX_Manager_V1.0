/**
 * What a finished job actually sprayed (#3242 audit, KI-185): the acres per field and each line's sprayed
 * quantity, from the completion record billing and stock already read. The Chemical Application Report, the
 * Chemical Summary and the applicator sheet print these, so after a partial spray they match stock and the invoice.
 */
import { supabase } from './db';

interface SprayRecordRow {
  id: string;
  created_at: string;
  sprayed_revision: number | null;
  planned_acres: number | string | null;
  job_applied_record_id: string | null;
  application_record_fields: Array<{ field_id: string | null; acres: number | string | null }> | null;
}

export interface SprayedFigures {
  fieldAcres: Map<string, number>;
  /** The record's planned and sprayed acre totals: each line's sprayed quantity is its plan scaled by them. */
  plannedAcres: number | null;
  sprayedAcres: number;
}

/**
 * The job's sprayed record, picked as billing picks it (_job_sprayed_record_20270418): the oldest job-level record
 * that kept what was sprayed. Null before completion, or for a job completed before KI-185: the plan stands.
 * `finishedForCrew`: a crew print of a finished job. Record access can hide the record from a crew member who is
 * not the job's applicator; when no record of the job is visible at all, the print is refused rather than silently
 * showing the plan (Luna 2026-12-10). A batch job keeps only per-pass records (close_field_job), so a crew member who
 * sees those passes prints as before (#3397 tracks batch figures).
 */
export async function readSprayedFigures(jobId: string, finishedForCrew = false): Promise<SprayedFigures | null> {
  const { data, error } = await supabase
    .from('application_records')
    .select('id, created_at, sprayed_revision, planned_acres, job_applied_record_id, application_record_fields(field_id, acres)')
    .eq('source_type', 'job')
    .eq('source_id', jobId);
  if (error) throw error;
  const rows = (data ?? []) as unknown as SprayRecordRow[];
  const jobRecords = rows.filter((rec) => rec.job_applied_record_id == null);
  if (finishedForCrew && rows.length === 0) {
    throw new Error('This finished job\'s spray record is not available to you. Ask the office to print it.');
  }
  const record = jobRecords
    .filter((rec) => rec.sprayed_revision != null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))[0];
  if (!record) return null;
  const fieldAcres = new Map<string, number>();
  for (const rf of record.application_record_fields ?? []) {
    if (rf.field_id) fieldAcres.set(rf.field_id, (fieldAcres.get(rf.field_id) ?? 0) + Number(rf.acres ?? 0));
  }
  const sprayedAcres = [...fieldAcres.values()].reduce((sum, acres) => sum + acres, 0);
  return { fieldAcres, plannedAcres: record.planned_acres == null ? null : Number(record.planned_acres), sprayedAcres };
}

/** A job field's sprayed acres when the record kept them, else its planned acres. */
export function sprayedAcres(figures: SprayedFigures | null, fieldId: string, planned: number): number {
  return figures ? figures.fieldAcres.get(fieldId) ?? 0 : planned;
}

/**
 * Fields at their sprayed acres. A field with 0 sprayed stays listed at 0: the record shows it was not sprayed, and the
 * applicator sheet refuses to print when its field list differs from the saved job's.
 */
export function sprayedFields<T extends { field_id: string; acres: number }>(figures: SprayedFigures | null, fields: T[]): T[] {
  return figures ? fields.map((f) => ({ ...f, acres: sprayedAcres(figures, f.field_id, f.acres) })) : fields;
}

/**
 * A job line's sprayed quantity: its planned quantity scaled by sprayed / planned acres, rounded to 4 places, exactly as
 * billing and stock compute it (_job_sprayed_qty_20270418). Not matched by line id: a later save of the job replaces
 * the line ids (Codex review on #3402).
 */
export function sprayedQuantity(figures: SprayedFigures | null, planned: number | null): number | null {
  if (!figures || planned == null || figures.plannedAcres == null) return planned;
  const { plannedAcres, sprayedAcres } = figures;
  if (sprayedAcres === plannedAcres || plannedAcres <= 0) return planned;
  return Math.round((planned * sprayedAcres / plannedAcres) * 10000) / 10000;
}
