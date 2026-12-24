// The office's form for one pass on a closed job being corrected: what it starts from, what is wrong with it, and what is
// sent. save_field_work_pass replaces the whole pass, so an edit sends back everything the form does not show exactly as it
// was read. Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
import { fromDate, parseDate, Time, toCalendarDate, toCalendarDateTime, toZoned } from '@internationalized/date';
import { BUSINESS_TIMEZONE } from '../../lib/dateUtils';
import { when } from './fieldJobUsageModel';
import type { JobTank } from './fieldWorkDetails';
import { acres, type FieldWorkField, type FieldWorkPass, type PassWeather } from './fieldWorkReviewModel';

export interface PassForm {
  fieldId: string;
  applicatorId: string;
  /** One row per tank sprayed; `sprayed` is the mix the pass was logged with, null on a tank chosen here (its mix now). */
  tanks: { loadId: string; sprayed: string | null; acres: string }[];
  rate: string;
  startDay: string | null;
  startTime: string;
  endDay: string | null;
  endTime: string;
  weather: { wind_mph: string; wind_direction: string; temp_f: string; humidity_pct: string };
  acresLeft: string;
  crewIds: string[];
  /** Restricted-use answers of a pass being added, by question. */
  answers: Record<string, string>;
  note: string;
}

/** The pass being edited (null = a missed pass being added) and the job's tanks as they are now. */
export interface PassSource { pass: FieldWorkPass | null; tanks: Map<string, JobTank> }

const text = (value: number | string | null | undefined) => (value === null || value === undefined ? '' : String(value));

/** A moment as Central day and clock time, whatever zone this computer is in. */
function centralParts(iso: string | null | undefined): { day: string | null; time: string } {
  if (!iso) return { day: null, time: '' };
  const at = fromDate(new Date(iso), BUSINESS_TIMEZONE);
  return { day: toCalendarDate(at).toString(), time: `${at.hour % 12 || 12}:${String(at.minute).padStart(2, '0')} ${at.hour < 12 ? 'AM' : 'PM'}` };
}

/** "9:30 AM", "930a", "14:05" or "09:30". "2:30" alone is not guessed: it could be either half of the day. */
export function readClock(value: string): { hour: number; minute: number } | null {
  const typed = value.trim();
  const half = /^(\d{1,2})(?::?([0-5]\d))?\s*([ap])\.?(?:m\.?)?$/i.exec(typed);
  if (half) {
    const hour = Number(half[1]);
    if (hour < 1 || hour > 12) return null;
    return { hour: (hour % 12) + (half[3].toLowerCase() === 'p' ? 12 : 0), minute: Number(half[2] ?? 0) };
  }
  const full = /^(0\d|1[3-9]|2[0-3]):([0-5]\d)$/.exec(typed);
  return full ? { hour: Number(full[1]), minute: Number(full[2]) } : null;
}

/** The moment a Central day and clock time mean: null for a time the clocks skipped, the first of a time they repeated. */
export function centralInstant(day: string | null, time: string): string | null {
  const at = readClock(time);
  if (!day || !at) return null;
  const local = toCalendarDateTime(parseDate(day), new Time(at.hour, at.minute));
  const zoned = toZoned(local, BUSINESS_TIMEZONE, 'earlier');
  return toCalendarDateTime(zoned).compare(local) === 0 ? zoned.toAbsoluteString() : null;
}

export function formFromPass(pass: FieldWorkPass): PassForm {
  const start = centralParts(pass.start_at);
  const end = centralParts(pass.end_at);
  const startDay = start.day ?? pass.spray_date;
  return {
    fieldId: pass.field.field_id ?? '',
    applicatorId: pass.applicator_id ?? '',
    tanks: pass.segments.length > 0
      ? pass.segments.map((s) => ({ loadId: s.load_id, sprayed: s.sprayed_revision_id ?? null, acres: String(s.applied_acres) }))
      : [{ loadId: '', sprayed: null, acres: text(pass.applied_acres) }],
    // A missing or zero rate has to be typed: left out, the database would fill in the job's.
    rate: savedRate(pass),
    startDay,
    startTime: start.time,
    endDay: end.day ?? startDay,
    endTime: end.time,
    weather: {
      wind_mph: text(pass.start_weather?.wind_mph), wind_direction: text(pass.start_weather?.wind_direction),
      temp_f: text(pass.start_weather?.temp_f), humidity_pct: text(pass.start_weather?.humidity_pct),
    },
    acresLeft: text(pass.field.acres_left),
    crewIds: pass.crew_member_ids ?? [],
    answers: {},
    note: pass.notes ?? '',
  };
}

export const emptyPassForm = (): PassForm => ({
  fieldId: '', applicatorId: '', tanks: [{ loadId: '', sprayed: null, acres: '' }], rate: '', startDay: null, startTime: '', endDay: null, endTime: '',
  weather: { wind_mph: '', wind_direction: '', temp_f: '', humidity_pct: '' }, acresLeft: '', crewIds: [], answers: {}, note: '',
});

const savedRate = (pass: FieldWorkPass) => (Number(pass.carrier_rate_gpa) > 0 ? text(pass.carrier_rate_gpa) : '');
const isNumber = (value: string) => /^(\d+(\.\d*)?|\.\d+)$/.test(value.trim());
const isPositive = (value: string) => isNumber(value) && Number(value) > 0;
const orNull = (value: string) => value.trim() || null;
const formAcres = (form: PassForm) => form.tanks.reduce((sum, tank) => sum + (isPositive(tank.acres) ? Number(tank.acres) : 0), 0);

/** The saved moment while its boxes read as they did, so an untouched time keeps its seconds and its repeated hour. */
function momentOf(form: PassForm, pass: FieldWorkPass | null, end: 'start' | 'end'): string | null {
  const [day, time, saved] = end === 'start' ? [form.startDay, form.startTime, pass?.start_at] : [form.endDay, form.endTime, pass?.end_at];
  const was = centralParts(saved);
  return saved && was.day === day && was.time === time.trim() ? saved : centralInstant(day, time);
}

const weatherChanged = (form: PassForm, pass: FieldWorkPass) => JSON.stringify(form.weather) !== JSON.stringify(formFromPass(pass).weather);

function timeProblem(form: PassForm, pass: FieldWorkPass | null): string | null {
  if (!form.startDay) return 'Choose the day it started.';
  const start = momentOf(form, pass, 'start');
  if (!start) return readClock(form.startTime) ? 'The clocks skipped that start time. Enter another.' : 'Enter the start time, such as 9:30 AM.';
  if (new Date(start).getTime() > Date.now()) return 'The start time is in the future.';
  if (form.endTime.trim() === '') return null;
  const end = momentOf(form, pass, 'end');
  if (!end) return form.endDay && readClock(form.endTime) ? 'The clocks skipped that finish time. Enter another.' : 'Enter the finish day and time, such as 11:15 AM.';
  if (new Date(end).getTime() < new Date(start).getTime()) return 'The finish is before the start.';
  return new Date(end).getTime() > Date.now() ? 'The finish time is in the future.' : null;
}

function weatherProblem({ weather: w }: PassForm): string | null {
  if (w.wind_mph.trim() && !isNumber(w.wind_mph)) return 'Enter the wind speed as a number.';
  if (w.temp_f.trim() && !isNumber(w.temp_f.trim().replace(/^-/, ''))) return 'Enter the temperature as a number.';
  return w.humidity_pct.trim() && !(isNumber(w.humidity_pct) && Number(w.humidity_pct) <= 100) ? 'Enter the humidity from 0 to 100.' : null;
}

/** The first thing that keeps this pass from being saved, top to bottom, or null. The database checks everything again. */
export function passProblem(form: PassForm, { pass, tanks }: PassSource): string | null {
  if (!form.fieldId) return 'Choose the field.';
  if (!form.applicatorId) return 'Choose who sprayed it.';
  if (form.tanks.some((tank) => !tank.loadId)) return 'Choose the tank it came from.';
  if (form.tanks.some((tank) => !tanks.has(tank.loadId))) return 'The tanks could not load. Close this, press Refresh and try again.';
  if (form.tanks.some((tank) => !isPositive(tank.acres))) return pass ? 'Enter acres above zero. To take the pass out, use Remove.' : 'Enter the acres sprayed.';
  if (!isPositive(form.rate)) return 'Enter the gallons per acre.';
  const time = timeProblem(form, pass);
  if (time) return time;
  if (form.acresLeft.trim() && !isNumber(form.acresLeft)) return 'Enter the acres left as a number.';
  return weatherProblem(form);
}

interface JobNow { fields: FieldWorkField[]; passes: FieldWorkPass[]; invoiced: boolean }

/** Other counted passes on this field and day: the database asks to keep or remove a repeat, so say so first. */
function repeatNote(form: PassForm, pass: FieldWorkPass | null, day: string | null, passes: FieldWorkPass[]): string | null {
  const same = passes.filter((p) => p !== pass && p.review_decision !== 'removed' && Number(p.applied_acres) > 0
    && p.field.field_id !== null && p.field.field_id === form.fieldId && p.spray_date === day);
  if (same.length === 0) return null;
  const listed = same.map((p) => `pass ${passes.indexOf(p) + 1}, ${acres(p.applied_acres)}`).join('; ');
  return `Already in the list on this field and day: ${listed}. You will be asked to keep or remove a repeat.`;
}

/** What the office should know before saving. None of these stops the save. */
export function passNotes(form: PassForm, { pass, tanks }: PassSource, job: JobNow): string[] {
  const start = momentOf(form, pass, 'start');
  const day = centralParts(start).day;
  const field = job.fields.find((f) => f.field_id === form.fieldId);
  const left = field ? field.acres_left + Number(pass?.applied_acres ?? 0) : 0;
  const mixedLater = form.tanks.map((tank) => tanks.get(tank.loadId)?.confirmedAt)
    .find((at) => at && start && new Date(start).getTime() < new Date(at).getTime());
  const weatherKept = pass && start !== pass.start_at && !weatherChanged(form, pass) && Object.values(form.weather).some((v) => v.trim());
  // Only a field with planned acres has a plan to compare with. A tenth of an acre is rounding, not a mistake.
  const over = field !== undefined && field.planned_acres > 0 && formAcres(form) > left + 0.1;
  const notes = [
    over && `This is more than the ${acres(left)} the plan has left on this field.`,
    over && field.closed_acres > 0 && `${acres(field.closed_acres)} of this field are closed as not sprayed. If they were sprayed, change the closed acres too.`,
    mixedLater && `The start is before the tank was recorded as mixed (${when(mixedLater)}).`,
    day && repeatNote(form, pass, day, job.passes),
    weatherKept && 'The weather was read for the old start time. Check it.',
    job.invoiced && 'The invoice does not change.',
    !job.invoiced && day && day !== pass?.spray_date && 'If this changes the job\'s first spray day, its prices are taken again for that day.',
  ];
  return notes.filter((note): note is string => Boolean(note));
}

function startWeather(form: PassForm, pass: FieldWorkPass | null, start: string): PassWeather | null {
  if (pass && !weatherChanged(form, pass)) return pass.start_weather ?? null;
  const w = form.weather;
  if (!Object.values(w).some((v) => v.trim())) return null;
  const at = fromDate(new Date(start), BUSINESS_TIMEZONE);
  return {
    time: `${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}`,
    temp_f: orNull(w.temp_f), wind_direction: orNull(w.wind_direction), wind_mph: orNull(w.wind_mph), humidity_pct: orNull(w.humidity_pct), source: 'manual',
  };
}

/** What only an edit carries: everything the form does not show, exactly as it was read. */
const keptFrom = (pass: FieldWorkPass) => ({
  vehicle_id: pass.vehicle_id,
  resume_note: pass.field.resume_note,
  extra_field_note: pass.field.extra_field_note,
  notes: pass.notes,
  rup_values: (pass.field.rup_values ?? []).map(({ prompt_id, product_id, value }) => ({ prompt_id, product_id, value })),
  end_weather: pass.end_weather ?? null,
  beginning_tach: pass.beginning_tach ?? null,
  end_tach: pass.end_tach ?? null,
});

/** The pass as save_field_work_pass takes it. Call only while passProblem is null. */
export function passPayload(form: PassForm, { pass, tanks }: PassSource) {
  const start = momentOf(form, pass, 'start') ?? '';
  return {
    applicator_id: form.applicatorId,
    field_id: form.fieldId,
    start_at: start,
    end_at: form.endTime.trim() === '' ? null : momentOf(form, pass, 'end'),
    acres_left: orNull(form.acresLeft),
    // Left out, the database keeps the saved rate to its last decimal.
    ...(pass && savedRate(pass) === form.rate.trim() ? {} : { carrier_rate_gpa: form.rate.trim() }),
    crew_member_ids: form.crewIds,
    segments: form.tanks.map((tank) => ({
      load_id: tank.loadId,
      sprayed_revision_id: tank.sprayed ?? tanks.get(tank.loadId)?.revisionId,
      observed_revision_id: tanks.get(tank.loadId)?.revisionId,
      applied_acres: tank.acres.trim(),
    })),
    start_weather: startWeather(form, pass, start),
    ...(pass ? keptFrom(pass) : {
      // The rig that carried the tank, as the crew's own form files it.
      vehicle_id: tanks.get(form.tanks[0].loadId)?.vehicleId ?? null,
      notes: orNull(form.note),
      rup_values: Object.entries(form.answers).filter(([, value]) => value.trim()).map(([prompt_id, value]) => ({ prompt_id, value: value.trim() })),
    }),
  };
}
