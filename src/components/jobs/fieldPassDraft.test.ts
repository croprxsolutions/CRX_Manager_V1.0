import { describe, expect, it } from 'vitest';
import { centralInstant, emptyPassForm, formFromPass, passNotes, passPayload, passProblem, readClock, sameForm, type PassForm } from './fieldPassDraft';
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
  ['L1', { loadId: 'L1', revisionId: 'V2', vehicleId: 'v1', confirmedAt: '2026-06-01T14:00:00Z', gallons: 400, noProduct: false, mix: 'complete' as const }],
  ['L2', { loadId: 'L2', revisionId: 'V9', vehicleId: 'v2', confirmedAt: '2026-06-02T14:00:00Z', gallons: 400, noProduct: false, mix: 'complete' as const }],
]);
const field: FieldWorkField = { field_id: 'F1', field_name: 'North', planned_acres: 50, sprayed_acres: 40, closed_acres: 0, acres_left: 10, reported_acres_left: 0 };
const job = { fields: [field], passes: [saved], invoiced: false, correctionEnded: false };
const BLANK = { wind_mph: '', wind_direction: '', temp_f: '', humidity_pct: '' };
const send = (form: PassForm, pass: FieldWorkPass | null = saved) => passPayload(form, { pass, tanks }, 'C1');
const edit = (over: Partial<PassForm> = {}) => ({ ...formFromPass(saved), ...over });
const missed = (over: Partial<PassForm> = {}): PassForm => ({ ...emptyPassForm(), fieldId: 'F1', applicatorId: 'a1', tanks: [{ loadId: 'L2', sprayed: null, acres: '12' }],
  rate: '10', startDay: '2026-06-02', startTime: '10:15 am', endDay: '2026-06-02', endTime: '', ...over });

describe('times', () => {
  it('a finish day alone is no change: without a finish time it is not sent', () => {
    const open = missed();
    expect(sameForm(open, { ...open, endDay: '2026-06-03' })).toBe(true);
    expect(sameForm(open, { ...open, endDay: '2026-06-03', endTime: '1:00 AM' })).toBe(false);
    expect(sameForm(edit(), edit({ endDay: '2026-06-02' }))).toBe(false);
  });

  it('reads a clock time only when the half of the day is certain', () => {
    expect(['9:30 AM', '930a', '9 am', '12:05 am', '12 pm', '1:15 P.M.', '14:05', '09:30'].map((t) => { const c = readClock(t); return c && `${c.hour}:${c.minute}`; }))
      .toEqual(['9:30', '9:30', '9:0', '0:5', '12:0', '13:15', '14:5', '9:30']);
    expect(['2:30', '10:30', '12:30', '13:00 pm', '0:30 am', '9:75 am', '25:00', 'noon', ''].map(readClock)).toEqual(Array(9).fill(null));
  });

  it('means Central time on any computer, with summer time, a skipped hour and a repeated one', () => {
    expect(centralInstant('2026-06-01', '9:30 AM')).toBe('2026-06-01T14:30:00.000Z');
    expect(centralInstant('2026-12-01', '9:30 AM')).toBe('2026-12-01T15:30:00.000Z');
    expect(centralInstant('2026-03-08', '2:30 AM')).toBeNull();
    // 1:30 happens twice on Nov 1, 2026: the first one is still summer time, and the form says which one it saves.
    expect(centralInstant('2026-11-01', '1:30 AM')).toBe('2026-11-01T06:30:00.000Z');
    const night = missed({ startDay: '2026-11-01', startTime: '1:30 AM', endDay: '2026-11-01', endTime: '3:00 AM' });
    expect(passNotes(night, { pass: null, tanks }, job)).toContain('The clocks went back that night, so 1:30 AM came twice. The first one is saved.');
    // A saved second 1:30 that is left alone stays the second one, and needs no note.
    const second = { ...saved, start_at: '2026-11-01T07:30:00+00:00', end_at: null };
    expect(send(formFromPass(second), second).start_at).toBe('2026-11-01T07:30:00+00:00');
    expect(passNotes(formFromPass(second), { pass: second, tanks }, job).join()).not.toMatch(/came twice/);
  });
});

describe('an edited pass', () => {
  const kept = {
    correction_id: 'C1', applicator_id: 'a1', vehicle_id: 'v1', field_id: 'F1', start_at: saved.start_at, end_at: saved.end_at,
    extra_field_note: 'by the creek', notes: ' windy corner ', resume_note: 'start at the gate', acres_left: '0', crew_member_ids: 'keep', rup_values: 'keep', start_weather: saved.start_weather, end_weather: saved.end_weather,
    beginning_tach: 101.5, end_tach: 103,
    segments: [{ load_id: 'L1', sprayed_revision_id: 'V1', observed_revision_id: 'V2', applied_acres: '40' }],
  };

  it('says keep for the crew and the restricted-use answers, and sends the rest back exactly as it was read', () => {
    expect(send(edit())).toEqual(kept);
  });

  it('changes the acres left from zero, from blank, or to blank', () => {
    expect(send(edit({ acresLeft: '6' }))).toEqual({ ...kept, acres_left: '6' });
    expect(send(edit({ acresLeft: '' }))).toEqual({ ...kept, acres_left: null });
    const none = { ...saved, field: { ...saved.field, acres_left: null } };
    expect(send(formFromPass(none), none)).toEqual({ ...kept, acres_left: null });
    expect(send({ ...formFromPass(none), acresLeft: '6' }, none)).toEqual({ ...kept, acres_left: '6' });
  });

  it('changes only what was typed; the rest of the pass stays', () => {
    const form = edit({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '32.5' }], rate: '12', startDay: '2026-05-30', endDay: '2026-05-30' });
    expect(passProblem(form, { pass: saved, tanks })).toBeNull();
    expect(send(form)).toEqual({ ...kept, carrier_rate_gpa: '12', start_at: '2026-05-30T14:30:00.000Z', end_at: '2026-05-30T16:00:00.000Z',
      segments: [{ ...kept.segments[0], applied_acres: '32.5' }] });
  });

  it('weather nobody touched is not checked and does not hold up another change', () => {
    const odd = { ...saved, start_weather: { ...saved.start_weather!, humidity_pct: 101 } };
    const form = { ...formFromPass(odd), rate: '12' };
    expect(passProblem(form, { pass: odd, tanks })).toBeNull();
    expect(send(form, odd).start_weather).toEqual(odd.start_weather);
    expect(passProblem({ ...form, weather: { ...form.weather, wind_mph: '3' } }, { pass: odd, tanks })).toMatch(/0 to 100/);
  });

  it('numbers nobody touched go back digit for digit, as any number an app wrote or a person types does', () => {
    for (const digits of ['12.3456789012345', '0.1', '33.333333333333336', '1234567.891']) {
      const read = { ...saved, segments: [{ ...saved.segments[0], applied_acres: JSON.parse(digits) }], field: { ...saved.field, acres_left: JSON.parse(digits) } };
      const sent = send({ ...formFromPass(read), rate: '12' }, read);
      expect([sent.segments[0].applied_acres, sent.acres_left]).toEqual([digits, digits]);
    }
  });

  it('crew and answers go in one order, however they were entered', () => {
    const one = { ...missed(), crewIds: ['m2', 'm1'], answers: { Q2: 'b', Q1: 'a' } };
    const other = { ...missed(), crewIds: ['m1', 'm2'], answers: { Q1: 'a', Q2: 'b' } };
    expect(JSON.stringify(passPayload(one, { pass: null, tanks }, 'C1'))).toBe(JSON.stringify(passPayload(other, { pass: null, tanks }, 'C1')));
  });

  it('changed weather is stored as typed by hand, at the start time; cleared weather is cleared', () => {
    const form = edit({ weather: { wind_mph: '12', wind_direction: 'S', temp_f: '-3', humidity_pct: '' } });
    expect(send(form).start_weather).toEqual({ time: '09:30', temp_f: '-3', wind_direction: 'S', wind_mph: '12', humidity_pct: null, source: 'manual' });
    expect(send(form).end_weather).toEqual(saved.end_weather);
    expect(send(edit({ weather: BLANK })).start_weather).toBeNull();
    const finish = edit({ endWeather: { ...BLANK, wind_mph: '11' } });
    expect(send(finish).end_weather).toEqual({ time: '11:00', temp_f: null, wind_direction: null, wind_mph: '11', humidity_pct: null, source: 'manual' });
    expect(send(finish).start_weather).toEqual(saved.start_weather);
  });

  it('a pass saved without gallons per acre needs them typed', () => {
    const noRate = { ...saved, carrier_rate_gpa: null };
    expect(passProblem(formFromPass(noRate), { pass: noRate, tanks })).toBe('Enter the gallons per acre.');
    expect(send({ ...formFromPass(noRate), rate: '8' }, noRate)).toMatchObject({ carrier_rate_gpa: '8' });
  });

  it('says what stops a save', () => {
    const problem = (over: Partial<PassForm>) => passProblem(edit(over), { pass: saved, tanks });
    expect(problem({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres: '0' }] })).toMatch(/use Remove/);
    expect(problem({ rate: '0' })).toBe('Enter the gallons per acre.');
    expect(problem({ startTime: '2:30' })).toMatch(/^Enter the start time/);
    expect(problem({ startDay: '2026-03-08', startTime: '2:30 AM' })).toMatch(/clocks skipped/);
    expect(problem({ endTime: '9:00 AM' })).toBe('The finish is before the start.');
    expect(problem({ startDay: '2999-01-01' })).toBe('The start time is in the future.');
    expect(problem({ weather: { ...BLANK, humidity_pct: '101' } })).toMatch(/0 to 100/);
    expect(problem({ endWeather: { ...BLANK, wind_mph: 'calm' } })).toMatch(/wind speed/);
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
    expect(notes({ startDay: '2026-05-30' })).toEqual([expect.stringMatching(/^The start is before the tank/), expect.stringMatching(/^The weather at the start was read/), expect.stringMatching(/prices are taken again/)]);
    expect(notes({ endTime: '11:30 AM' })).toEqual(['The weather at the finish was read for the old finish time. Check it.']);
  });

  it('compares with the plan even when the field is already over it', () => {
    // 50 planned, 10 closed, this pass 55: the database shows 0 left, but 40 is what this pass may use.
    const over = { ...saved, applied_acres: 55 };
    const now = { ...job, passes: [over], fields: [{ ...field, sprayed_acres: 55, closed_acres: 10, acres_left: 0 }] };
    const notes = (acres: string) => passNotes(edit({ tanks: [{ loadId: 'L1', sprayed: 'V1', acres }] }), { pass: over, tanks }, now);
    expect(notes('45')[0]).toBe('This is more than the 40 ac the plan has left on this field.');
    expect(notes('40')).toEqual([]);
  });

  it("says when the acres left may have to be closed again: a save of the field's last pass with acres left", () => {
    const left = { ...saved, field: { ...saved.field, acres_left: 10 } };
    const notes = (passes: FieldWorkPass[], closed = 10) => passNotes({ ...formFromPass(left), rate: '12' }, { pass: left, tanks }, { ...job, passes, fields: [{ ...field, closed_acres: closed }] });
    expect(notes([left])).toEqual(['Before Finish, you may need to close the 10 ac left on this field as not sprayed, even if you closed them before.']);
    expect(notes([left], 0)).toEqual(['Before Finish, you may need to close the 10 ac left on this field as not sprayed.']);
    // A later pass on the field reports what is left now.
    const later = { ...saved, record_id: 'R2', start_at: '2026-06-02T14:00:00Z', spray_date: '2026-06-02', applied_acres: 0 };
    expect(notes([left, later])).toEqual([]);
    expect(notes([left, { ...later, review_decision: 'removed' }])).toHaveLength(1);
  });

  it('goes by the order of the list for a pass that keeps its times, and by the times for the others', () => {
    const CLOSE = /^Before Finish, you may need to close/;
    const open = (over: Partial<FieldWorkPass> = {}) => ({ ...saved, field: { ...saved.field, acres_left: 10 }, ...over });
    const together = (record_id: string, end_at: string | null) => ({ ...saved, record_id, end_at, applied_acres: 0 });
    const closes = (pass: FieldWorkPass | null, form: PassForm, passes: FieldWorkPass[]) => passNotes(form, { pass, tanks }, { ...job, passes }).some((note) => CLOSE.test(note));
    // All start together. The list is in the database's order, whatever the ids and whichever finish is missing.
    for (const [ours, theirs] of [[saved.end_at, '2026-06-01T23:00:00Z'], [saved.end_at, saved.end_at], [saved.end_at, null], [null, saved.end_at], [null, null]]) {
      const pass = open({ end_at: ours });
      for (const id of ['R0', 'R2']) {
        const other = together(id, theirs);
        expect(closes(pass, formFromPass(pass), [pass, other])).toBe(false);
        expect(closes(pass, formFromPass(pass), [other, pass])).toBe(true);
      }
    }
    // A finish typed now moves the pass, so its old place no longer counts. Saved: 11:00 AM; the other finished at noon.
    const noon = together('R0', '2026-06-01T17:00:00Z'), pass = open();
    expect(closes(pass, { ...formFromPass(pass), endTime: '1:00 PM' }, [pass, noon])).toBe(true);
    expect(closes(pass, { ...formFromPass(pass), endTime: '11:30 AM' }, [pass, noon])).toBe(false);
    // A new pass: a later finish on file is later; where a finish is missing, the new one is taken as the last.
    const start = '2026-06-02T15:15:00.000Z', added = missed({ acresLeft: '10' });
    const onFile = (end_at: string | null) => [{ ...together('R9', end_at), start_at: start, spray_date: '2026-06-02' }];
    expect(closes(null, { ...added, endTime: '11:00 AM' }, onFile('2026-06-02T18:00:00Z'))).toBe(false);
    expect(closes(null, { ...added, endTime: '2:00 PM' }, onFile('2026-06-02T18:00:00Z'))).toBe(true);
    expect(closes(null, { ...added, endTime: '11:00 AM' }, onFile(null))).toBe(true);
    expect(closes(null, added, onFile('2026-06-02T18:00:00Z'))).toBe(true);
  });

  it('says when the pass or its correction moved on after the form was opened', () => {
    expect(passNotes(edit(), { pass: saved, tanks }, { ...job, passes: [{ ...saved, entry_version: 4 }] })).toEqual([expect.stringMatching(/^The pass in the list changed .* press Save pass again to confirm it/)]);
    expect(passNotes(edit(), { pass: saved, tanks }, { ...job, correctionEnded: true })).toEqual([expect.stringMatching(/^The correction this form was opened in has ended/)]);
  });
});

describe('a missed pass', () => {
  it("takes the tank's mix and rig as they are now", () => {
    const form = missed({ endWeather: { ...BLANK, wind_mph: '9' }, answers: { Q1: ' 55 ', Q2: '' }, crewIds: ['m2'], note: ' late ticket ' });
    expect(passProblem(form, { pass: null, tanks })).toBeNull();
    expect(send(form, null)).toEqual({ correction_id: 'C1', applicator_id: 'a1', field_id: 'F1', vehicle_id: 'v2', start_at: '2026-06-02T15:15:00.000Z', end_at: null,
      acres_left: null, carrier_rate_gpa: '10', crew_member_ids: ['m2'], notes: 'late ticket', rup_values: [{ prompt_id: 'Q1', value: '55' }], start_weather: null,
      // No finish time was typed, so the reading has none either.
      end_weather: { time: null, temp_f: null, wind_direction: null, wind_mph: '9', humidity_pct: null, source: 'manual' },
      segments: [{ load_id: 'L2', sprayed_revision_id: 'V9', observed_revision_id: 'V9', applied_acres: '12' }] });
  });

  it('refuses a tank Finish would refuse: only water in it, no gallons, or too many tanks behind it', () => {
    const problem = (over: object) => passProblem(missed(), { pass: null, tanks: new Map(tanks).set('L2', { ...tanks.get('L2')!, ...over }) });
    expect(problem({ noProduct: true })).toMatch(/cannot be filed/);
    expect(problem({ gallons: 0 })).toMatch(/cannot be filed/);
    expect(problem({ mix: 'tooLong' })).toMatch(/cannot be filed/);
    expect(problem({ mix: 'missing' })).toBeNull();
  });

  it('asks for what is missing, top to bottom, and names a pass already on that field and day', () => {
    expect(passProblem(emptyPassForm(), { pass: null, tanks })).toBe('Choose the field.');
    expect(passProblem(missed({ applicatorId: '' }), { pass: null, tanks })).toBe('Choose who sprayed it.');
    expect(passProblem(missed({ tanks: [{ loadId: '', sprayed: null, acres: '12' }] }), { pass: null, tanks })).toBe('Choose the tank it came from.');
    expect(passNotes(missed({ startDay: '2026-06-01', tanks: [{ loadId: 'L1', sprayed: null, acres: '5' }] }), { pass: null, tanks }, job))
      .toContain('Already in the list on this field and day: pass 1, 40 ac. You may be asked to keep or remove a repeat.');
  });

  it('notes blank restricted-use answers and a field whose state is unknown; neither stops the save', () => {
    const notes = (over: Partial<FieldWorkField>, form = missed()) => passNotes(form, { pass: null, tanks }, { ...job, fields: [{ ...field, ...over }] }).filter((n) => /restricted-use/.test(n));
    const asked = { state: 'IA', rup_prompts: [{ prompt_id: 'Q1', label: 'Certification' }] };
    expect(notes({ state: null, rup_prompts: [] })).toEqual([expect.stringMatching(/^This field has no state on file/)]);
    expect(notes({ state: 'IA', rup_prompts: [] })).toEqual([]);
    expect(notes(asked)).toEqual(['A restricted-use question is blank. That is fine unless a restricted-use product was sprayed.']);
    expect(notes(asked, missed({ answers: { Q1: '55' } }))).toEqual([]);
    expect(passProblem(missed(), { pass: null, tanks })).toBeNull();
  });
});
