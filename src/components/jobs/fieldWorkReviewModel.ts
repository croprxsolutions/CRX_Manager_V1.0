// Shapes and pure helpers for FieldWorkReview (kept apart so the component file exports only the component).
import { sanitizeError } from '../../lib/db';
import { BUSINESS_TIMEZONE, parseLocalDate } from '../../lib/dateUtils';

export const acres = (value: number | null | undefined) =>
  `${Number(value ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ac`;
export const day = (value: string | null) => (value
  ? parseLocalDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  : 'No date');
export const clock = (value: string | null) => (value
  ? new Date(value).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: BUSINESS_TIMEZONE })
  : null);


export interface FieldWorkField {
  field_id: string;
  field_name: string;
  planned_acres: number;
  sprayed_acres: number;
  closed_acres: number;
  acres_left: number;
  reported_acres_left: number;
  /** The field's state; blank means its restricted-use questions are unknown. */
  state?: string | null;
  /** The restricted-use questions of the field's state. */
  rup_prompts?: { prompt_id: string; label: string | null }[];
}

export interface PassWeather {
  time: string | null; temp_f: number | string | null; wind_direction: string | null; wind_mph: number | string | null; humidity_pct: number | string | null;
  source?: string | null;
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
  carrier_rate_gpa?: number | null;
  beginning_tach?: number | null;
  end_tach?: number | null;
  duplicate: boolean;
  start_weather?: PassWeather | null;
  end_weather?: PassWeather | null;
  crew_member_ids?: string[];
  field: {
    field_id: string | null;
    field_name: string | null;
    extra_field: boolean | null;
    extra_field_note: string | null;
    acres_left: number | null;
    resume_note: string | null;
    rup_values?: { prompt_id: string; label: string | null; product_id: string | null; value: string }[] | null;
  };
  created_by: string | null;
  segments: { segment_id: string; load_id: string; applied_acres: number; changed: boolean; current_revision_id?: string | null; sprayed_revision_id?: string }[];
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
 * What Finish correction is sure to refuse, from what is already read: the reader lists no blockers on a closed job. Same
 * rules as _field_job_close_checks (20270502010000). Its other checks need the database, whose own refusal then shows.
 * A job left with no sprayed acres ends as unsprayed instead, and none of these are checked.
 */
export function finishBlockers(work: FieldJobWork, nameOf: (field: FieldWorkField) => string): string[] {
  if ((work.status !== 'completed' && work.status !== 'invoiced') || Number(work.applied_acres) <= 0) return [];
  const blockers = work.fields.flatMap((field) => [
    ...(field.sprayed_acres <= 0 && field.closed_acres < field.planned_acres
      ? [`${nameOf(field)} has no sprayed acres. Add its pass, or close all ${acres(field.planned_acres)} of it as not sprayed.`] : []),
    ...(field.reported_acres_left > field.closed_acres
      ? [`The last pass on ${nameOf(field)} reports ${acres(field.reported_acres_left)} left. Close them as not sprayed, or correct that pass.`] : []),
  ]);
  if (work.passes.some((pass) => pass.duplicate)) blockers.push('A pass may duplicate another on the same field and day. Keep or remove it first.');
  return [...new Set(blockers)];
}

/**
 * The acres a closure should start from. The entry replaces the closed total, so an existing closure starts from what is
 * already closed (never less than the crew reported left); a first closure from the crew's report, else what the plan shows.
 */
export function suggestedClosureAcres(field: FieldWorkField): number {
  if (field.closed_acres > 0) return Math.max(field.closed_acres, field.reported_acres_left);
  return field.reported_acres_left > 0 ? field.reported_acres_left : field.acres_left;
}

const shown = (value: number | string | null | undefined) => (value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim());

function weatherText(label: string, w: PassWeather | null | undefined): string | null {
  if (!w) return null;
  const parts = [shown(w.temp_f) && `${shown(w.temp_f)}°F`,
    (shown(w.wind_mph) || shown(w.wind_direction)) && `wind ${[shown(w.wind_direction), shown(w.wind_mph) && `${shown(w.wind_mph)} mph`].filter(Boolean).join(' ')}`,
    shown(w.humidity_pct) && `${shown(w.humidity_pct)}% humidity`].filter(Boolean);
  // The database returns a time of day with seconds (09:00:00); the crew entered minutes.
  const time = shown(w.time)?.slice(0, 5);
  // The legal record keeps where the reading came from (typed or a weather service).
  const source = shown(w.source);
  return parts.length === 0 ? null : `${label}${time ? ` ${time}` : ''}: ${parts.join(', ')}${source ? ` (${source})` : ''}`;
}

/** What close copies into the legal record besides the tanks: weather, crew and restricted-use answers, in plain words. */
export function passRecordFacts(pass: FieldWorkPass, crew: string[] | undefined, productNames: Map<string, string> = new Map()) {
  const weather = [weatherText('start', pass.start_weather), weatherText('end', pass.end_weather)].filter(Boolean).join(' · ');
  // An answer given for one restricted-use product names it: two passes can share the text but not the product.
  const answers = (pass.field.rup_values ?? []).map((a) => `${a.label ?? 'Answer'}${a.product_id ? ` (${productNames.get(a.product_id) ?? `product ${a.product_id}`})` : ''}: ${a.value}`).join('; ');
  return {
    weather: weather || 'none recorded',
    crew: crew === undefined ? 'could not load' : crew.length > 0 ? crew.join(', ') : 'none',
    answers: answers || 'none',
  };
}

/** What could be read of a pass: 'tooLong' when a tank it sprayed is past the carry limit, so its mix is not worked out. */
export interface PassReading { status: 'complete' | 'missing' | 'tooLong'; facts: Record<string, string> }
/**
 * What the office may do with a possible duplicate. compared: decide freely. missing: something could not be read.
 * removeOnly: this pass alone is past the carry limit, so close refuses it unless it is removed. held: another pass is
 * past the limit; `overlong` holds the visible pass numbers that are.
 */
export interface LookAlikes { state: 'compared' | 'missing' | 'removeOnly' | 'held'; lines: string[]; overlong: number[] }

/** Numbers refer to the visible list, even when a note or removed pass sits between two matches. */
export function compareLookAlikes(pass: FieldWorkPass, passes: FieldWorkPass[], read: (p: FieldWorkPass) => PassReading): LookAlikes {
  const others = passes.filter((p) => p !== pass && p.review_decision !== 'removed' && Number(p.applied_acres) > 0
    && p.field.field_id !== null && p.field.field_id === pass.field.field_id && p.spray_date === pass.spray_date);
  const group = passes.filter((p) => p === pass || others.includes(p));
  const number = (p: FieldWorkPass) => passes.indexOf(p) + 1;
  // An unreadable pass comes first: nothing in the group is decided, not even an over-long one, until it can be read.
  if (group.some((p) => read(p).status === 'missing')) return { state: 'missing', lines: [], overlong: [] };
  const overlong = group.filter((p) => read(p).status === 'tooLong');
  const removeOnly = overlong.length === 1 && overlong[0] === pass && others.length > 0;
  if (overlong.length > 0 && !removeOnly) return { state: 'held', lines: [], overlong: overlong.map(number) };
  const mine = read(pass).facts;
  const lines = others.map((other) => {
    const theirs = read(other).facts;
    const differences = Object.keys(mine).filter((key) => mine[key] !== theirs[key]);
    const label = others.length > 1 ? `pass ${number(other)}` : 'the other pass on this field and day';
    return differences.length
      ? `Differs from ${label} in${others.length > 1 ? '' : ':'} ${differences.join(', ')}.`
      : `Matches ${label} in every detail shown.`;
  });
  return { state: removeOnly ? 'removeOnly' : 'compared', lines, overlong: overlong.map(number) };
}

export type Names = (id: string | null, name: string) => string;
export const passWhere = (pass: FieldWorkPass, names: Names) => (pass.field.field_name !== null
  ? names(pass.field.field_id, pass.field.field_name)
  : `Note only: ${pass.field.extra_field_note ?? 'no field named'}`);
export const rateText = (rate: number | null | undefined) => (rate === undefined ? ''
  : ` · ${rate === null ? 'no gallons per acre recorded' : `${rate.toLocaleString('en-US', { maximumFractionDigits: 3 })} gal/acre`}`);
