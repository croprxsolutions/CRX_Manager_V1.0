// Shapes and pure helpers for FieldWorkReview (kept apart so the component file exports only the component).
import { sanitizeError } from '../../lib/db';

export interface FieldWorkField {
  field_id: string;
  field_name: string;
  planned_acres: number;
  sprayed_acres: number;
  closed_acres: number;
  acres_left: number;
  reported_acres_left: number;
}

export interface FieldWorkPass {
  record_id: string;
  applicator_id: string | null;
  vehicle_id: string | null;
  spray_date: string | null;
  start_at: string | null;
  end_at: string | null;
  entry_source: string | null;
  entry_version: number;
  review_decision: 'removed' | 'kept' | null;
  review_reason: string | null;
  notes: string | null;
  applied_acres: number | null;
  duplicate: boolean;
  field: {
    field_id: string | null;
    field_name: string | null;
    extra_field: boolean | null;
    extra_field_note: string | null;
    acres_left: number | null;
    resume_note: string | null;
  };
  created_by: string | null;
  segments: { segment_id: string; load_id: string; applied_acres: number; changed: boolean; current_revision_id?: string | null }[];
}

export interface FieldJobWork {
  job_id: string;
  status: string;
  ready_for_review: boolean;
  planned_acres: number;
  applied_acres: number;
  fields: FieldWorkField[];
  passes: FieldWorkPass[];
  close_blockers: string[];
}

/** The database's sentence after its code ("FIELD_PASS_CHANGED: This pass changed ..."), else the shared wording. */
export function fieldWorkErrorMessage(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  const match = /^(?:FIELD|IDEMPOTENCY)_[A-Z_]+:\s*(.+)$/s.exec(message);
  return match ? match[1].trim() : sanitizeError(error);
}

/**
 * The acres a closure should start from. The entry replaces the closed total, so an existing closure starts from what is
 * already closed (never less than the crew reported left); a first closure from the crew's report, else what the plan shows.
 */
export function suggestedClosureAcres(field: FieldWorkField): number {
  if (field.closed_acres > 0) return Math.max(field.closed_acres, field.reported_acres_left);
  return field.reported_acres_left > 0 ? field.reported_acres_left : field.acres_left;
}
