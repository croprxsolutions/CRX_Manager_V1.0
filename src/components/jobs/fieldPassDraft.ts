// The office's form for one pass on a closed job being corrected: what it starts from, what is wrong with it, and what is
// sent. save_field_work_pass replaces the whole pass, so an edit sends back what the form does not show exactly as it was
// read, and "keep" for the crew and the restricted-use answers, whose names and questions it would take from today's lists.
// Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
import { fromDate, parseDate, Time, toCalendarDate, toCalendarDateTime, toZoned } from '@internationalized/date';
import { BUSINESS_TIMEZONE } from '../../lib/dateUtils';
import { when } from './fieldJobUsageModel';
import type { TankInfo } from './fieldWorkDetails';
import { acres, type FieldWorkField, type FieldWorkPass, type PassWeather } from './fieldWorkReviewModel';

export interface WeatherForm { wind_mph: string; wind_direction: string; temp_f: string; humidity_pct: string }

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
  weather: WeatherForm;
  endWeather: WeatherForm;
  acresLeft: string;
  /** Ground crew of a pass being added. */
  crewIds: string[];
  /** Restricted-use answers of a pass being added, by question. */
  answers: Record<string, string>;
  note: string;
}

/** One of the job's tanks as it is now. */
export type JobTank = Pick<TankInfo, 'loadId' | 'revisionId' | 'vehicleId' | 'confirmedAt' | 'gallons' | 'noProduct' | 'mix'>;
/** The pass being edited (null = a missed pass being added), the job's tanks, and those tanks as they were when the form opened. */
export interface PassSource { pass: FieldWorkPass | null; tanks: Map<string, JobTank>; opened?: Map<string, JobTank> }

/** Finish files no pass from a tank that holds only water, has no gallons, or has more than 100 earlier tanks behind it. */
export const canBeFiled = (tank: JobTank) => !tank.noProduct && tank.gallons > 0 && tank.mix !== 'tooLong';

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

/** The moment a Central day and clock time mean: null for a time the clocks skipped. A time they repeated means the first. */
export function centralInstant(day: string | null, time: string, repeated: 'earlier' | 'later' = 'earlier'): string | null {
  const at = readClock(time);
  if (!day || !at) return null;
  const local = toCalendarDateTime(parseDate(day), new Time(at.hour, at.minute));
  const zoned = toZoned(local, BUSINESS_TIMEZONE, repeated);
  return toCalendarDateTime(zoned).compare(local) === 0 ? zoned.toAbsoluteString() : null;
}

const weatherForm = (w: PassWeather | null | undefined): WeatherForm => ({
  wind_mph: text(w?.wind_mph), wind_direction: text(w?.wind_direction), temp_f: text(w?.temp_f), humidity_pct: text(w?.humidity_pct),
});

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
    weather: weatherForm(pass.start_weather),
    endWeather: weatherForm(pass.end_weather),
    acresLeft: text(pass.field.acres_left),
    crewIds: [],
    answers: {},
    note: pass.notes ?? '',
  };
}

export const emptyPassForm = (): PassForm => ({
  fieldId: '', applicatorId: '', tanks: [{ loadId: '', sprayed: null, acres: '' }], rate: '', startDay: null, startTime: '', endDay: null, endTime: '',
  weather: weatherForm(null), endWeather: weatherForm(null), acresLeft: '', crewIds: [], answers: {}, note: '',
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

const weatherAt = (form: PassForm, pass: FieldWorkPass | null, end: 'start' | 'end') => (end === 'start'
  ? { typed: form.weather, saved: pass?.start_weather } : { typed: form.endWeather, saved: pass?.end_weather });
const isBlank = (typed: WeatherForm) => Object.values(typed).every((v) => !v.trim());
const isSaved = (typed: WeatherForm, saved: PassWeather | null | undefined) => JSON.stringify(typed) === JSON.stringify(weatherForm(saved));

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

function weatherProblem(w: WeatherForm): string | null {
  if (w.wind_mph.trim() && !isNumber(w.wind_mph)) return 'Enter the wind speed as a number.';
  if (w.temp_f.trim() && !isNumber(w.temp_f.trim().replace(/^-/, ''))) return 'Enter the temperature as a number.';
  return w.humidity_pct.trim() && !(isNumber(w.humidity_pct) && Number(w.humidity_pct) <= 100) ? 'Enter the humidity from 0 to 100.' : null;
}

/** The first thing that keeps this pass from being saved, top to bottom, or null. The database checks everything again. */
export function passProblem(form: PassForm, { pass, tanks }: PassSource): string | null {
  if (!form.fieldId) return 'Choose the field.';
  if (!form.applicatorId) return 'Choose who sprayed it.';
  if (form.tanks.some((tank) => !tank.loadId)) return 'Choose the tank it came from.';
  if (form.tanks.some((tank) => !tanks.get(tank.loadId)?.revisionId)) return 'The tanks could not load. Close this, press Refresh and try again.';
  if (!pass && form.tanks.some((tank) => { const now = tanks.get(tank.loadId); return now && !canBeFiled(now); })) return 'A pass from that tank cannot be filed as the tank is now. Choose another, or have an admin correct the tank.';
  if (form.tanks.some((tank) => !isPositive(tank.acres))) return pass ? 'Enter acres above zero. To take the pass out, use Remove.' : 'Enter the acres sprayed.';
  if (!isPositive(form.rate)) return 'Enter the gallons per acre.';
  const time = timeProblem(form, pass);
  if (time) return time;
  if (form.acresLeft.trim() && !isNumber(form.acresLeft)) return 'Enter the acres left as a number.';
  // Weather nobody touched goes back as it was, whatever it reads.
  return (['start', 'end'] as const).map((end) => weatherAt(form, pass, end)).map(({ typed, saved }) => (isSaved(typed, saved) ? null : weatherProblem(typed))).find(Boolean) ?? null;
}

/** The job as last read. `correctionEnded`: the correction the form was opened in is no longer the open one. */
interface JobNow { fields: FieldWorkField[]; passes: FieldWorkPass[]; invoiced: boolean; correctionEnded: boolean }
type Note = string | false | null | undefined;

const counts = (pass: FieldWorkPass) => pass.review_decision !== 'removed';

/** Other counted passes on this field and day: the database asks to keep or remove a repeat, so say so first. */
function repeatNote(form: PassForm, pass: FieldWorkPass | null, day: string | null, passes: FieldWorkPass[]): string | null {
  const same = passes.filter((p) => p.record_id !== pass?.record_id && counts(p) && Number(p.applied_acres) > 0
    && p.field.field_id !== null && p.field.field_id === form.fieldId && p.spray_date === day);
  if (same.length === 0) return null;
  const listed = same.map((p) => `pass ${passes.indexOf(p) + 1}, ${acres(p.applied_acres)}`).join('; ');
  return `Already in the list on this field and day: ${listed}. You may be asked to keep or remove a repeat.`;
}

/** The form was opened on something that has moved on since. */
function staleNotes(pass: FieldWorkPass | null, job: JobNow): Note[] {
  const now = pass && job.passes.find((p) => p.record_id === pass.record_id);
  return [
    now && now.entry_version !== pass.entry_version
      && 'The pass in the list changed after this form was opened. If that was your own save, press Save pass again to confirm it. If not, close this and edit the pass as it is now.',
    job.correctionEnded && 'The correction this form was opened in has ended, so a new save will be refused. Close this and start again.',
  ];
}

/** The acres beside the plan, and the acres left that Finish will ask about. */
function acresNotes(form: PassForm, pass: FieldWorkPass | null, start: string | null, field: FieldWorkField, passes: FieldWorkPass[]): Note[] {
  const others = passes.filter((p) => p.record_id !== pass?.record_id && counts(p) && p.field.field_id === field.field_id);
  const room = Math.max(0, field.planned_acres - field.closed_acres - others.reduce((sum, p) => sum + Number(p.applied_acres ?? 0), 0));
  // Only a field with planned acres has a plan to compare with. A tenth of an acre is rounding, not a mistake.
  const over = field.planned_acres > 0 && formAcres(form) > room + 0.1;
  // Finish goes by the field's last pass: of two that start together, the one that finished later. The list is in the database's order, so
  // while this pass keeps its times its place there decides. With new times, or for a new pass, only the times are known: where a finish
  // is missing or the same, the database goes by when each was first saved, and this guesses by id. Whether an earlier closure still counts
  // after this save is the database's rule too, so the note says "may".
  const end = form.endTime.trim() ? momentOf(form, pass, 'end') : null;
  const place = pass && start === pass.start_at && end === pass.end_at ? passes.findIndex((p) => p.record_id === pass.record_id) : -1;
  const after = (theirs: string | null, ours: string | null, unknown: number) => (theirs && ours ? new Date(theirs).getTime() - new Date(ours).getTime() : unknown);
  const later = (p: FieldWorkPass) => {
    const startGap = after(p.start_at, start, -1);
    if (startGap === 0 && place >= 0) return passes.indexOf(p) > place;
    const gap = startGap || after(p.end_at, end, 0);
    return gap > 0 || (gap === 0 && pass !== null && p.record_id > pass.record_id);
  };
  const last = !others.some(later);
  return [
    over && `This is more than the ${acres(room)} the plan has left on this field.`,
    over && field.closed_acres > 0 && `${acres(field.closed_acres)} of this field are closed as not sprayed. If they were sprayed, change the closed acres too.`,
    last && isPositive(form.acresLeft) && `Before Finish, you may need to close the ${acres(Number(form.acresLeft))} left on this field as not sprayed${field.closed_acres > 0 ? ', even if you closed them before' : ''}.`,
  ];
}

/** Answers stay optional (Mason 2026-12-06), so a blank one is said, not refused. An edit keeps the saved answers. */
function answerNote(form: PassForm, field: FieldWorkField): Note {
  const prompts = field.rup_prompts ?? [];
  if (prompts.length === 0) return !field.state && 'This field has no state on file, so its restricted-use questions are unknown. If a restricted-use product was sprayed, set the field\'s state first.';
  return prompts.some((p) => !form.answers[p.prompt_id]?.trim()) && 'A restricted-use question is blank. That is fine unless a restricted-use product was sprayed.';
}

function timeNotes(form: PassForm, pass: FieldWorkPass | null): Note[] {
  const moved = (end: 'start' | 'end') => {
    const { typed, saved } = weatherAt(form, pass, end);
    return pass && momentOf(form, pass, end) !== pass[`${end}_at`] && isSaved(typed, saved) && !isBlank(typed);
  };
  const twice = ([['start', form.startDay, form.startTime], ['end', form.endDay, form.endTime]] as const).find(([end, day, time]) => {
    const first = centralInstant(day, time);
    return first !== centralInstant(day, time, 'later') && momentOf(form, pass, end) === first;
  });
  return [
    twice && `The clocks went back that night, so ${twice[2].trim()} came twice. The first one is saved.`,
    moved('start') && 'The weather at the start was read for the old start time. Check it.',
    moved('end') && 'The weather at the finish was read for the old finish time. Check it.',
  ];
}

/** What the office should know before saving. None of these stops the save. */
export function passNotes(form: PassForm, { pass, tanks, opened }: PassSource, job: JobNow): string[] {
  const start = momentOf(form, pass, 'start');
  const day = centralParts(start).day;
  const field = job.fields.find((f) => f.field_id === form.fieldId);
  const mixedLater = form.tanks.map((tank) => tanks.get(tank.loadId)?.confirmedAt)
    .find((at) => at && start && new Date(start).getTime() < new Date(at).getTime());
  const corrected = form.tanks.some(({ loadId }) => { const then = opened?.get(loadId); return then && tanks.get(loadId) && tanks.get(loadId)?.revisionId !== then.revisionId; });
  const notes: Note[] = [
    ...staleNotes(pass, job),
    corrected && 'The tank was corrected after this form was opened. Check what it holds now before saving.',
    ...(field ? acresNotes(form, pass, start, field, job.passes) : []),
    mixedLater && `The start is before the tank was recorded as mixed (${when(mixedLater)}).`,
    day && repeatNote(form, pass, day, job.passes),
    ...timeNotes(form, pass),
    !pass && field && answerNote(form, field),
    job.invoiced && 'The invoice does not change.',
    !job.invoiced && day && day !== pass?.spray_date && 'If this changes the job\'s first spray day, its prices are taken again for that day.',
  ];
  return notes.filter((note): note is string => Boolean(note));
}

/** Weather left alone goes back as it was read; typed weather carries the pass's own time (none when no finish is known). */
function weatherSent(form: PassForm, pass: FieldWorkPass | null, end: 'start' | 'end'): PassWeather | null {
  const { typed: w, saved } = weatherAt(form, pass, end);
  if (pass && isSaved(w, saved)) return saved ?? null;
  if (isBlank(w)) return null;
  const moment = momentOf(form, pass, end);
  const at = moment ? fromDate(new Date(moment), BUSINESS_TIMEZONE) : null;
  return {
    time: at && `${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}`,
    temp_f: orNull(w.temp_f), wind_direction: orNull(w.wind_direction), wind_mph: orNull(w.wind_mph), humidity_pct: orNull(w.humidity_pct), source: 'manual',
  };
}

/** What only an edit carries: what the form does not show and the database would clear, exactly as it was read. */
const keptFrom = (pass: FieldWorkPass) => ({
  vehicle_id: pass.vehicle_id,
  extra_field_note: pass.field.extra_field_note,
  resume_note: pass.field.resume_note,
  crew_member_ids: 'keep',
  rup_values: 'keep',
  notes: pass.notes,
  beginning_tach: pass.beginning_tach ?? null,
  end_tach: pass.end_tach ?? null,
});

/** Whether the form says anything the save would carry: a finish day without a finish time is not sent. */
export const sameForm = (a: PassForm, b: PassForm) => {
  const meant = (form: PassForm) => JSON.stringify(form.endTime.trim() === '' ? { ...form, endDay: null } : form);
  return meant(a) === meant(b);
};

/** The pass as save_field_work_pass takes it, for the correction the form was opened in. Call only while passProblem is null. */
export function passPayload(form: PassForm, { pass, tanks }: PassSource, correctionId: string) {
  return {
    correction_id: correctionId,
    applicator_id: form.applicatorId,
    field_id: form.fieldId,
    start_at: momentOf(form, pass, 'start') ?? '',
    end_at: form.endTime.trim() === '' ? null : momentOf(form, pass, 'end'),
    acres_left: orNull(form.acresLeft),
    // Left out, the database keeps the saved rate to its last decimal.
    ...(pass && savedRate(pass) === form.rate.trim() ? {} : { carrier_rate_gpa: form.rate.trim() }),
    segments: form.tanks.map((tank) => ({
      load_id: tank.loadId,
      sprayed_revision_id: tank.sprayed ?? tanks.get(tank.loadId)?.revisionId,
      observed_revision_id: tanks.get(tank.loadId)?.revisionId,
      applied_acres: tank.acres.trim(),
    })),
    start_weather: weatherSent(form, pass, 'start'),
    end_weather: weatherSent(form, pass, 'end'),
    ...(pass ? keptFrom(pass) : {
      // The rig that carried the tank, as the crew's own form files it.
      vehicle_id: tanks.get(form.tanks[0].loadId)?.vehicleId ?? null,
      notes: orNull(form.note),
      // In one order, however they were entered: the same pass typed again after a lost reply is then the same request.
      crew_member_ids: [...form.crewIds].sort(),
      rup_values: Object.entries(form.answers).sort(([a], [b]) => (a < b ? -1 : 1)).filter(([, value]) => value.trim()).map(([prompt_id, value]) => ({ prompt_id, value: value.trim() })),
    }),
  };
}
