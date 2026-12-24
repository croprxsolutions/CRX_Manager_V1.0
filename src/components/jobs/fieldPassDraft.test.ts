import { describe, expect, it } from 'vitest';
import { centralInstant, emptyPassForm, formFromPass, passNotes, passPayload, passProblem, readClock, type PassForm } from './fieldPassDraft';
import type { FieldWorkField, FieldWorkPass } from './fieldWorkReviewModel';

const saved: FieldWorkPass = {
  record_id: 'R1', applicator_id: 'a1', vehicle_id: 'v1', spray_date: '2026-06-01', start_at: '2026-06-01T14:30:42.5+00:00', end_at: '2026-06-01T16:00:00+00:00',
  entry_source: 'phone', entry_version: 3, review_decision: null, review_reason: null, notes: ' windy corner ', applied_acres: 40, carrier_rate_gpa: 10.125,
  beginning_tach: 101.5, end_tach: 103, duplicate: false, crew_member_ids: ['m1'], created_by: 'a1',
  start_weather: { time: '09:30:00', temp_f: 61, wind_direction: 'NW', wind_mph: 7, humidity_pct: 55, source: 'auto' },
  end_weather: { time: '11:00:00', temp_f: 66, wind_direction: 'W', wind_mph: 9, humidity_pct: 50, source: 'manual' },
  field: { field_id: 'F1', field_name: 'North', extra_field: false, extra_field_note: 'by the creek', acres_left: 0, resume_note: 'start at the gate',
    rup_values: [{ prompt_id: 'Q1', label: 'Certification', product_id: 'P1', value: '123' }] },
  segments: [{ segment_id: 'S1', load_id: 'L1', sprayed_revision_id: 'V1', current_revision_id: 'V2', applied_acres: 40, changed: true }],
};
const tanks = new Map([
  ['L1', { loadId: 'L1', revisionId: 'V2', vehicleId: 'v1', confirmedAt: '2026-06-01T14:00:00Z' }],
  ['L2', { loadId: 'L2', revisionId: 'V9', vehicleId: 'v2', confirmedAt: '2026-06-02T14:00:00Z' }],
]);
const field: FieldWorkField = { field_id: 'F1', field_name: 'North', planned_acres: 50, sprayed_acres: 40, closed_acres: 0, acres_left: 10, reported_acres_left: 0 };
const job = { fields: [field], passes: [saved], invoiced: false };
const edit = (over: Partial<PassForm> = {}) => ({ ...formFromPass(saved), ...over });
const missed = (over: Partial<PassForm> = {}): PassForm => ({ ...emptyPassForm(), fieldId: 'F1', applicatorId: 'a1', tanks: [{ loadId: 'L2', sprayed: null, acres: '12' }],
  rate: '10', startDay: '2026-06-02', startTime: '10:15 am', endDay: '2026-06-02', endTime: '', ...over });

describe('times', () => {
  it('reads a clock time only when the half of the day is certain', () => {
    expect(['9:30 AM', '930a', '9 am', '12:05 am', '12 pm', '1:15 P.M.', '14:05', '09:30'].map((t) => { const c = readClock(t); return c && `${c.hour}:${c.minute}`; }))
      .toEqual(['9:30', '9:30', '9:0', '0:5', '12:0', '13:15', '14:5', '9:30']);
    expect(['2:30', '10:30', '12:30', '13:00 pm', '0:30 am', '9:75 am', '25:00', 'noon', ''].map(readClock)).toEqual(Array(9).fill(null));
  });

  it('means Central time on any computer, with summer time, a skipped hour and a repeated one', () => {
    expect(centralInstant('2026-06-01', '9:30 AM')).toBe('2026-06-01T14:30:00.000Z');
    expect(centralInstant('2026-12-01', '9:30 AM')).toBe('2026-12-01T15:30:00.000Z');
    expect(centralInstant('2026-03-08', '2:30 AM')).toBeNull();
    // 1:30 happens twice on Nov 1, 2026: the first one is still summer time.
    expect(centralInstant('2026-11-01', '1:30 AM')).toBe('2026-11-01T06:30:00.000Z');
  });
});

describe('an edited pass', () => {
  const kept = {
    applicator_id: 'a1', vehicle_id: 'v1', field_id: 'F1', start_at: saved.start_at, end_at: saved.end_at, acres_left: '0', resume_note: 'start at the gate',
    extra_field_note: 'by the creek', notes: ' windy corner ', crew_member_ids: ['m1'], start_weather: saved.start_weather, end_weather: saved.end_weather,
    beginning_tach: 101.5, end_tach: 103, rup_values: [{ prompt_id: 'Q1', product_id: 'P1', value: '123' }],
    segments: [{ load_id: 'L1', sprayed_revision_id: 'V1', observed_revision_id: 'V2', applied_acres: '40' }],
  };

  it('sends back everything it does not change exactly as it was read', () => {
    expect(passPayload(edit(), { pass: saved, tanks })).toEqual(kept);
  });

  it('changes only what was typed; the rest of the pass stays', () => {
    const form = edit({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '32.5' }], rate: '12', startDay: '2026-05-30', endDay: '2026-05-30' });
    expect(passProblem(form, { pass: saved, tanks })).toBeNull();
    expect(passPayload(form, { pass: saved, tanks })).toEqual({ ...kept, carrier_rate_gpa: '12', start_at: '2026-05-30T14:30:00.000Z', end_at: '2026-05-30T16:00:00.000Z',
      segments: [{ ...kept.segments[0], applied_acres: '32.5' }] });
  });

  it('changed weather is stored as typed by hand, at the start time; cleared weather is cleared', () => {
    const form = edit({ weather: { wind_mph: '12', wind_direction: 'S', temp_f: '-3', humidity_pct: '' } });
    expect(passPayload(form, { pass: saved, tanks }).start_weather).toEqual({ time: '09:30', temp_f: '-3', wind_direction: 'S', wind_mph: '12', humidity_pct: null, source: 'manual' });
    expect(passPayload(edit({ weather: { wind_mph: '', wind_direction: '', temp_f: '', humidity_pct: '' } }), { pass: saved, tanks }).start_weather).toBeNull();
  });

  it('a pass saved without gallons per acre needs them typed', () => {
    const noRate = { ...saved, carrier_rate_gpa: null };
    expect(passProblem(formFromPass(noRate), { pass: noRate, tanks })).toBe('Enter the gallons per acre.');
    expect(passPayload({ ...formFromPass(noRate), rate: '8' }, { pass: noRate, tanks })).toMatchObject({ carrier_rate_gpa: '8' });
  });

  it('says what stops a save', () => {
    const problem = (over: Partial<PassForm>) => passProblem(edit(over), { pass: saved, tanks });
    expect(problem({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '0' }] })).toMatch(/use Remove/);
    expect(problem({ rate: '0' })).toBe('Enter the gallons per acre.');
    expect(problem({ startTime: '2:30' })).toMatch(/^Enter the start time/);
    expect(problem({ startDay: '2026-03-08', startTime: '2:30 AM' })).toMatch(/clocks skipped/);
    expect(problem({ endTime: '9:00 AM' })).toBe('The finish is before the start.');
    expect(problem({ startDay: '2999-01-01' })).toBe('The start time is in the future.');
    expect(problem({ weather: { wind_mph: '', wind_direction: '', temp_f: '', humidity_pct: '101' } })).toMatch(/0 to 100/);
    expect(passProblem(edit(), { pass: saved, tanks: new Map() })).toMatch(/tanks could not load/);
  });

  it('notes what the office should know, and never the pass itself as a repeat', () => {
    const notes = (over: Partial<PassForm>, invoiced = false) => passNotes(edit(over), { pass: saved, tanks }, { ...job, invoiced });
    expect(notes({})).toEqual([]);
    expect(notes({}, true)).toEqual(['The invoice does not change.']);
    // 10 acres are left beside this pass's own 40.
    expect(notes({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '50' }] })).toEqual([]);
    expect(notes({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '51' }] })).toEqual(['This is more than the 50 ac the plan has left on this field.']);
    expect(passNotes(edit({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '51' }] }), { pass: saved, tanks }, { ...job, fields: [{ ...field, closed_acres: 10, acres_left: 0 }] }))
      .toEqual(['This is more than the 40 ac the plan has left on this field.', '10 ac of this field are closed as not sprayed. If they were sprayed, change the closed acres too.']);
    expect(notes({ startDay: '2026-05-30' })).toEqual([expect.stringMatching(/^The start is before the tank/), expect.stringMatching(/^The weather was read/), expect.stringMatching(/prices are taken again/)]);
  });
});

describe('a missed pass', () => {
  it("takes the tank's mix and rig as they are now", () => {
    const form = missed({ answers: { Q1: ' 55 ', Q2: '' }, crewIds: ['m2'], note: ' late ticket ' });
    expect(passProblem(form, { pass: null, tanks })).toBeNull();
    expect(passPayload(form, { pass: null, tanks })).toEqual({ applicator_id: 'a1', field_id: 'F1', vehicle_id: 'v2', start_at: '2026-06-02T15:15:00.000Z', end_at: null,
      acres_left: null, carrier_rate_gpa: '10', crew_member_ids: ['m2'], notes: 'late ticket', rup_values: [{ prompt_id: 'Q1', value: '55' }], start_weather: null,
      segments: [{ load_id: 'L2', sprayed_revision_id: 'V9', observed_revision_id: 'V9', applied_acres: '12' }] });
  });

  it('asks for what is missing, top to bottom, and names a pass already on that field and day', () => {
    expect(passProblem(emptyPassForm(), { pass: null, tanks })).toBe('Choose the field.');
    expect(passProblem(missed({ applicatorId: '' }), { pass: null, tanks })).toBe('Choose who sprayed it.');
    expect(passProblem(missed({ tanks: [{ loadId: '', sprayed: null, acres: '12' }] }), { pass: null, tanks })).toBe('Choose the tank it came from.');
    expect(passNotes(missed({ startDay: '2026-06-01', tanks: [{ loadId: 'L1', sprayed: null, acres: '5' }] }), { pass: null, tanks }, job))
      .toContain('Already in the list on this field and day: pass 1, 40 ac. You will be asked to keep or remove a repeat.');
  });
});
