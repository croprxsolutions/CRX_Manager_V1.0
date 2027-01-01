import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../lib/db', () => ({ supabase: { from } }));

import { CompletionAcresUnreadableError, acresNotes, checkAcres, completionAcresInfo, confirmAcresMessage, dateSprayedError, dateSprayedNote, latestSprayDate, loggedAcres, readCompletionReview, suggestAcres } from './completionAcres';

type Line = { field_id: string; applied_acres: number | string };
const field = (id: string, planned: number | null, size: Partial<{ total_acres: number; override_acres: number; measured_acres: number }> = {}, sort = 0) => ({
  field_id: id, acres_to_treat: planned, sort_order: sort,
  field: { field_name: id.toUpperCase(), total_acres: null, override_acres: null, measured_acres: null, ...size },
});
const pass = (id: string, lines: Line[], applied: number | null = null, day: string | null = null) => ({ id, application_date: day, applied_acres: applied, job_applied_record_fields: lines });

function chain(result: unknown) {
  const c: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok) };
  for (const m of ['select', 'eq', 'is', 'maybeSingle']) c[m] = () => c;
  return c;
}
const job = (over: Record<string, unknown> = {}) => ({
  status: 'in_progress', updated_at: 't1', customer_id: 'c1', customer: { farm_name: 'Smith Farm' }, application_service_id: null,
  applicator_id: 'joe', ground_crew_id: null, vehicle_id: null, total_acres: 80,
  job_fields: [field('a', 80)], job_chemicals: [{ id: 'q', quantity: 20 }], job_field_shares: [], job_location_dispatches: [], job_applied_records: [],
  ...over,
});
async function review(over: Record<string, unknown> = {}) {
  from.mockReturnValue(chain({ data: job(over), error: null }));
  return readCompletionReview('job-1', true);
}

beforeEach(() => from.mockReset());

describe('what the boxes start at', () => {
  it('is the plan when nothing is logged, using the server\'s own plan fallback', async () => {
    const r = await review({ job_fields: [field('a', 80), field('b', null, { total_acres: 40 }, 1), field('c', 0, { total_acres: 60 }, 2)], total_acres: 999 });
    expect(suggestAcres(r)).toEqual({ a: '80', b: '40', c: '0' });
    expect(r.plannedTotal).toBe(120);
  });
  it('is blank when the log differs from the plan, and the plan when they agree', async () => {
    const r = await review({
      job_fields: [field('a', 80), field('b', 40, {}, 1)],
      job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30 }, { field_id: 'b', applied_acres: 40 }])],
    });
    expect(suggestAcres(r)).toEqual({ a: '', b: '40' });
    expect(loggedAcres(r)).toEqual({ a: '30', b: '40' });
  });
  it('offers a logged 0, and nothing for a field with no log', async () => {
    const r = await review({
      job_fields: [field('a', 80), field('b', 40, {}, 1), field('c', 20, {}, 2)],
      job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30 }, { field_id: 'c', applied_acres: 0 }])],
    });
    expect(suggestAcres(r)).toEqual({ a: '', b: '', c: '' });
    expect(loggedAcres(r)).toEqual({ a: '30', c: '0' });
  });
  it('does not offer a log above the plan', async () => {
    const r = await review({
      job_fields: [field('a', 40), field('b', 30, {}, 1)],
      job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 45 }, { field_id: 'b', applied_acres: 20 }])],
    });
    expect(loggedAcres(r)).toEqual({ b: '20' });
    expect(acresNotes(r, suggestAcres(r)).a).toMatch(/More acres are logged than planned/);
  });
  it('offers a typed pass total for a one-field job, but not when a pass names a removed field', async () => {
    expect(loggedAcres(await review({ job_applied_records: [pass('p1', [], 30)] }))).toEqual({ a: '30' });
    const removed = await review({ job_applied_records: [pass('p1', [{ field_id: 'gone', applied_acres: 30 }], 30)] });
    expect([loggedAcres(removed), suggestAcres(removed), removed.unassigned]).toEqual([{}, { a: '' }, 30]);
  });
  it('offers nothing when a multi-field job has acres tied to no field', async () => {
    const r = await review({
      job_fields: [field('a', 80), field('b', 40, {}, 1)],
      job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 80 }]), pass('p2', [], 20)],
    });
    expect([loggedAcres(r), suggestAcres(r)]).toEqual([{}, { a: '', b: '' }]);
    expect([r.unassigned, r.loggedTotal]).toEqual([20, 100]);
  });
  it('adds 0.1 and 0.2 to exactly 0.3 and counts the passes', async () => {
    const r = await review({ job_fields: [field('a', 0.3)], job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 0.1 }]), pass('p2', [{ field_id: 'a', applied_acres: '0.2' }])] });
    expect(suggestAcres(r)).toEqual({ a: '0.3' });
    expect(r.fields[0].passCount).toBe(2);
  });
  it('keeps every decimal of a plan or a log', async () => {
    for (const value of [80.123456789, 66.66666666666667, 30.0000000091]) {
      const plan = await review({ job_fields: [field('a', value)] });
      expect(suggestAcres(plan)).toEqual({ a: String(value) });
      expect(checkAcres(plan, suggestAcres(plan)).errors).toEqual({});
    }
    expect(loggedAcres(await review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30.0000000091 }])] }))).toEqual({ a: '30.0000000091' });
  });
  it('counts only the passes that hold acres', async () => {
    const r = await review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30 }]), pass('p2', [], 0)] });
    expect([loggedAcres(r), r.fields[0].passCount]).toEqual([{ a: '30' }, 1]);
  });
});

describe('what may be sent', () => {
  it.each(['', '  ', '12e', '-5', '1e2', '30,5', '+30', '0x10', '30.', `1.${'1'.repeat(41)}`])('refuses %j and names the field', async (text) => {
    const c = checkAcres(await review(), { a: text });
    expect(c.errors.a).toContain('A');
    expect(c.payload).toEqual([]);
  });
  it('refuses more acres than the field has, by its largest known size', async () => {
    const r = await review({ job_fields: [field('a', 80, { override_acres: 90 })] });
    expect(checkAcres(r, { a: '800' }).errors.a).toMatch(/more than A has \(90\)/);
    expect(checkAcres(r, { a: '90' }).errors).toEqual({});
  });
  it('sees a hair over the size, and a tiny amount as more than zero', async () => {
    const r = await review();
    expect(checkAcres(r, { a: '80.000000001' }).errors.a).toMatch(/more than A has/);
    expect(checkAcres(r, { a: '0.000000001' }).errors).toEqual({});
  });
  it('tells fields with the same name apart, by farm and then by order', async () => {
    const home = (id: string, farm: string | null, sort: number) => {
      const f = field(id, 40, {}, sort);
      return { ...f, field: { ...f.field, field_name: 'Home', customer: farm ? { farm_name: farm } : null } };
    };
    const r = await review({ job_fields: [home('a', 'North Farm', 0), home('b', 'South Farm', 1), home('c', 'South Farm', 2), field('d', 40, {}, 3)] });
    expect(r.fields.map((f) => f.name)).toEqual(['Home (North Farm)', 'Home (South Farm), field 2 of 4', 'Home (South Farm), field 3 of 4', 'D']);
    const text = confirmAcresMessage(r, checkAcres(r, { a: '40', b: '0', c: '1', d: '2' }), '2026-12-22');
    expect(text).toContain('Home (North Farm): 40; Home (South Farm), field 2 of 4: 0');
  });
  it('has no cap for a field with no known size', async () => {
    const r = await review({ job_fields: [field('a', 0)], job_chemicals: [] });
    expect(checkAcres(r, { a: '15' }).errors).toEqual({});
  });
  it('refuses a job with product and no planned acres, whatever is typed: the server cannot scale the amount', async () => {
    for (const job_fields of [[field('a', 0)], [field('a', null)], [field('a', 0, { measured_acres: 80 }), field('b', 0, {}, 1)]]) {
      const r = await review({ job_fields });
      for (const a of ['', '0', '15']) expect(checkAcres(r, { a, b: '5' }).errors['']).toMatch(/Enter the planned acres on the job's fields first/);
    }
  });
  it('allows a field planned at 0 beside a planned one, and product lines with no amount', async () => {
    const mixed = await review({ job_fields: [field('a', 80), field('b', 0, {}, 1)] });
    expect(checkAcres(mixed, { a: '80', b: '20' })).toMatchObject({ errors: {}, total: 100 });
    expect(checkAcres(mixed, { a: '0', b: '20' }).errors).toEqual({});
    expect(checkAcres(await review({ job_fields: [field('a', 0)], job_chemicals: [{ id: 'q', quantity: 0 }] }), { a: '15' }).errors).toEqual({});
  });
  it('refuses all zeros, except on a job with no plan and no product', async () => {
    expect(checkAcres(await review(), { a: '0' }).errors['']).toMatch(/cancel the job/);
    expect(checkAcres(await review({ job_fields: [field('a', 0)] }), { a: '0' }).errors['']).toMatch(/cancel the job/);
    expect(checkAcres(await review({ job_fields: [field('a', 0)], job_chemicals: [] }), { a: '0' }).errors).toEqual({});
  });
  it('sends each field its own acres and lists every one in the confirm box', async () => {
    const r = await review({ job_fields: [field('b', 40, {}, 1), field('a', 80)], job_applied_records: [pass('p1', [], 50)] });
    const c = checkAcres(r, { a: '10', b: '20' });
    expect(c.payload).toEqual([{ field_id: 'a', acres_applied: '10' }, { field_id: 'b', acres_applied: '20' }]);
    const text = confirmAcresMessage(r, c, '2026-12-22');
    expect(text).toContain('for Smith Farm: A: 10; B: 20. Total 30 of 120 planned acres.');
    expect(text).toContain('less than the 50 acres logged');
  });
  it('notes a number that differs from the log', async () => {
    const r = await review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30 }])] });
    expect(acresNotes(r, { a: '25' }).a).toBe('The log says 30 acres.');
    expect(acresNotes(r, { a: '30' })).toEqual({});
    expect(acresNotes(r, { a: '85' }).a).toBe('The log says 30 acres. More than planned.');
  });
});

it('the confirm box names the customer on a job with no fields too', async () => {
  const r = await review({ job_fields: [] });
  expect(confirmAcresMessage(r, checkAcres(r, {}), '2026-12-22')).toContain('for Smith Farm?');
});

describe('the date sprayed', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-23T18:00:00Z'), toFake: ['Date'] }); });
  afterEach(() => vi.useRealTimers());
  const passes = [pass('p1', [], 10, '2026-12-22'), pass('p2', [], 20, '2026-12-21')];
  it.each([
    ['the first logged day on a job never started', { job_date: '2026-12-20', job_applied_records: passes }, '2026-12-21'],
    ['the job date with nothing logged', { job_date: '2026-12-20' }, '2026-12-20'],
    ['today when the job date is still to come', { job_date: '2026-12-30' }, '2026-12-23'],
    ['the day it was started, late evening Central included', { job_date: '2026-12-20', job_applied_records: passes, applied_info: { actual_start_time: '2026-12-23T03:00:00Z' } }, '2026-12-22'],
  ])('starts at %s', async (_name, over, day) => {
    expect((await review(over)).suggestedDate).toBe(day);
  });
  it('says the same day in the confirm box and in what is sent', async () => {
    const r = await review({ applied_info: [{ actual_start_time: '2026-12-23T15:00:00Z' }] });
    const c = checkAcres(r, { a: '30' });
    expect(completionAcresInfo(c, r, '2026-12-22')).toEqual({
      field_acres: [{ field_id: 'a', acres_applied: '30' }], acres_confirmed: true, sprayed_on: '2026-12-22', expected_job_updated_at: 't1',
    });
    expect(confirmAcresMessage(r, c, '2026-12-22')).toContain('Date sprayed: 12/22/2026.');
  });
  // The server works out the time: whatever this computer's clock says, the request is the day the person confirmed.
  it.each([
    ['9 am', '2026-12-23T15:00:00Z'], ['noon', '2026-12-23T18:00:00Z'], ['a minute past noon', '2026-12-23T18:01:00Z'],
    ['the last minute of the day', '2026-12-24T05:59:00Z'], ['just after midnight, the page left open', '2026-12-24T06:01:00Z'],
    ['a clock a month behind', '2026-11-23T18:00:00Z'],
  ])('is sent as a day and never as a time: %s', async (_name, clock) => {
    vi.setSystemTime(new Date(clock));
    for (const start of [null, '2026-12-20T22:00:00Z', '2026-12-23T14:00:00Z']) {
      const r = await review({ applied_info: { actual_start_time: start } });
      for (const day of ['2026-12-19', '2026-12-20', '2026-12-23']) {
        const info = completionAcresInfo(checkAcres(r, { a: '30' }), r, day);
        expect(info).toMatchObject({ sprayed_on: day });
        expect(info).not.toHaveProperty('actual_start_time');
        expect(info).not.toHaveProperty('actual_end_time');
      }
    }
  });
  // Today is the Central day, whatever the computer's own time zone or the season.
  it.each([
    ['winter, a minute before midnight', '2026-12-24T05:59:00Z', '2026-12-23'], ['winter, midnight', '2026-12-24T06:00:00Z', '2026-12-24'],
    ['summer, a minute before midnight', '2026-07-02T04:59:00Z', '2026-07-01'], ['summer, midnight', '2026-07-02T05:00:00Z', '2026-07-02'],
    ['the spring change begins', '2027-03-14T06:00:00Z', '2027-03-14'], ['the spring change ends', '2027-03-15T04:59:00Z', '2027-03-14'],
    ['the fall change begins', '2026-11-01T05:00:00Z', '2026-11-01'], ['the fall change ends', '2026-11-02T05:59:00Z', '2026-11-01'],
  ])('is suggested and allowed up to the Central day: %s', async (_name, clock, today) => {
    vi.setSystemTime(new Date(clock));
    const r = await review({ job_date: '2030-01-01' });
    expect(r.suggestedDate).toBe(today);
    expect(latestSprayDate(r)).toBe(today);
    expect(dateSprayedError(r, today)).toBe('');
    const next = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    expect(dateSprayedError(r, next)).toMatch(/future/);
  });
  it.each([
    ['no field and no acres', pass('p1', [], null, '2026-12-21')],
    ['a line at 0', pass('p1', [{ field_id: 'a', applied_acres: 0 }], 80, '2026-12-21')],
  ])('an entry with %s is not a day of spraying', async (_name, weatherOnly) => {
    const r = await review({ job_date: '2026-12-20', job_applied_records: [weatherOnly, pass('p2', [{ field_id: 'a', applied_acres: 30 }], null, '2026-12-22')] });
    expect(r.suggestedDate).toBe('2026-12-22');
    expect(dateSprayedNote(r, '2026-12-22')).toBe('The job date is 12/20/2026.');
    // With nothing sprayed on the log, the planned day is the better guess.
    expect((await review({ job_date: '2026-12-20', job_applied_records: [weatherOnly] })).suggestedDate).toBe('2026-12-20');
  });
  it('refuses a blank or future date and notes other logged days', async () => {
    expect(dateSprayedError(null, null)).toMatch(/Enter the date/);
    expect(dateSprayedError(null, '2026-12-24')).toMatch(/future/);
    expect(dateSprayedError(null, '2026-12-23')).toBe('');
    // A year typed as 26 is year 26 to the date box.
    expect(dateSprayedError(null, '0026-12-20')).toMatch(/all four digits/);
    // The server's own start day is never refused by a slow computer clock.
    const ahead = await review({ applied_info: { actual_start_time: '2026-12-24T18:00:00Z' } });
    expect(dateSprayedError(ahead, '2026-12-24')).toBe('');
    expect(latestSprayDate(ahead)).toBe('2026-12-24');
    expect(dateSprayedError(ahead, '2026-12-25')).toMatch(/future/);
    const r = await review({ job_applied_records: passes });
    expect(dateSprayedNote(r, '2026-12-23')).toBe('Spraying is logged on 12/21/2026, 12/22/2026.');
    expect(dateSprayedNote(await review({ job_date: '2026-12-23' }), '2026-12-23')).toBe('');
    expect(dateSprayedNote(await review({ job_date: '2026-12-20', applied_info: { actual_start_time: '2026-12-23T18:00:00Z' } }), '2026-12-22'))
      .toBe('The job was started on 12/23/2026. The job date is 12/20/2026.');
  });
});

describe('what counts as a change', () => {
  const base = { job_fields: [field('a', 80), field('b', 80, {}, 1)], job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30 }], 30)] };
  it.each([
    ['the customer', { customer_id: 'c2' }],
    ['the applicator', { applicator_id: 'sam' }],
    ['a dispatch', { job_location_dispatches: [{ id: 'd1', applicator_id: 'sam' }] }],
    ['a chemical line', { job_chemicals: [{ id: 'q', quantity: 25 }] }],
    ['the service charge setting', { application_service_bills_customer: false }],
    ['the day of a pass', { job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 30 }], 30, '2026-12-01')] }],
    ['the notes', { notes: 'Skip the creek side' }],
    ['the job date', { job_date: '2026-12-01' }],
    ['a pass moved to another field', { job_applied_records: [pass('p1', [{ field_id: 'b', applied_acres: 30 }], 30)] }],
    ['a pass replaced by one with the same acres', { job_applied_records: [pass('p9', [{ field_id: 'a', applied_acres: 30 }], 30)] }],
  ])('%s does', async (_name, change) => {
    expect((await review({ ...base, ...change })).signature).not.toBe((await review(base)).signature);
  });
  it('the main payer does, on its own: starting a job may write it', async () => {
    const other = await review({ ...base, job_field_shares: [{ id: 's1', is_primary: true }] });
    expect(other.payers).not.toBe((await review(base)).payers);
    expect(other.signature).toBe((await review(base)).signature);
  });
  it('a print stamp or row order does not', async () => {
    const other = await review({ ...base, updated_at: 't2', job_fields: [...base.job_fields].reverse() });
    expect(other.signature).toBe((await review(base)).signature);
    expect(other.updatedAt).toBe('t2');
  });
});

describe('reads that must not look like "nothing logged"', () => {
  it('stops on an unreadable job, a bad stored number and a failed read', async () => {
    from.mockReturnValue(chain({ data: null, error: null }));
    await expect(readCompletionReview('job-1', true)).rejects.toBeInstanceOf(CompletionAcresUnreadableError);
    await expect(review({ total_acres: -1 })).rejects.toBeInstanceOf(CompletionAcresUnreadableError);
    await expect(review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: 'NaN' }])] })).rejects.toBeInstanceOf(CompletionAcresUnreadableError);
    from.mockReturnValue(chain({ data: null, error: { message: 'down' } }));
    await expect(readCompletionReview('job-1', true)).rejects.toEqual({ message: 'down' });
  });
  it('a bad stored field size does not block a job whose plan is good', async () => {
    const r = await review({ job_fields: [field('a', 80, { override_acres: -5, total_acres: 90 })] });
    expect(checkAcres(r, { a: '90' }).errors).toEqual({});
    expect(checkAcres(r, { a: '91' }).errors.a).toBeTruthy();
  });
  it('an applicator reads the crew views, asks for no prices or percentages, and gets the version and the products', async () => {
    const asked: Record<string, string> = {};
    from.mockImplementation((t: string) => {
      const c = chain({
        data: t === 'jobs_crew' ? job({ job_chemicals: undefined, job_field_shares: undefined, job_fields: [field('a', 0)] })
          : t === 'job_chemicals_crew' ? [{ id: 'q', quantity: 20 }] : [],
        error: null,
      });
      c.select = (text: string) => { asked[t] = text; return c; };
      return c;
    });
    const r = await readCompletionReview('job-1', false);
    expect(Object.keys(asked)).toEqual(['jobs_crew', 'job_chemicals_crew', 'job_field_shares_crew']);
    expect(Object.values(asked).join()).not.toMatch(/price|cost|pct|bills_customer/);
    expect(r.updatedAt).toBe('t1');
    expect(checkAcres(r, { a: '0' }).errors['']).toMatch(/cancel the job/);
  });
  it('an applicator is stopped when the products cannot be read', async () => {
    from.mockImplementation((t: string) => chain(t === 'jobs_crew' ? { data: job(), error: null } : { data: null, error: { message: 'down' } }));
    await expect(readCompletionReview('job-1', false)).rejects.toEqual({ message: 'down' });
  });
});

describe('awkward log rows', () => {
  it('a one-field pass with no field line and no acres, as a weather-only entry saves, leaves the box blank', async () => {
    expect(suggestAcres(await review({ job_applied_records: [pass('p1', [], 0)] }))).toEqual({ a: '' });
    expect(suggestAcres(await review({ job_applied_records: [pass('p1', [])] }))).toEqual({ a: '' });
  });
  it('a pass line with no field counts as tied to none', async () => {
    const r = await review({ job_applied_records: [{ id: 'p1', applied_acres: 30, job_applied_record_fields: [{ field_id: null, applied_acres: 10 }, { field_id: null, applied_acres: 20 }] }] });
    expect([r.unassigned, suggestAcres(r)]).toEqual([30, { a: '' }]);
  });
  // A bare number is what a page would get without the text read; the database's own division gives 16 decimals or more.
  it.each(['0.000001234567890123456', 0.000001234567890123456])('logged acres with more than 17 decimals are offered as they are: %s', async (value) => {
    const r = await review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: value }])] });
    expect(loggedAcres(r)).toEqual({ a: '0.000001234567890123456' });
    expect(checkAcres(r, loggedAcres(r)).payload).toEqual([{ field_id: 'a', acres_applied: '0.000001234567890123456' }]);
  });
  it('a plan of a third is sent to its last decimal, not rounded up past the size of the field', async () => {
    const third = '66.6666666666666667';
    const r = await review({ job_fields: [{ ...field('a', null), acres_to_treat: third }], job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: third }])] });
    expect(suggestAcres(r)).toEqual({ a: third });
    expect(checkAcres(r, suggestAcres(r))).toMatchObject({ errors: {}, payload: [{ field_id: 'a', acres_applied: third }] });
    expect(checkAcres(r, { a: '66.66666666666667' }).errors.a).toContain('more than');
  });
  it('every acreage is read as text, so no decimal is lost on the way', async () => {
    const asked: string[] = [];
    const reply = chain({ data: job(), error: null });
    from.mockReturnValue({ ...reply, select: (columns: string) => { asked.push(columns); return reply; } });
    await readCompletionReview('job-1', true);
    await readCompletionReview('job-1', false).catch(() => {});
    const names = asked.slice(0, 2).join(' ').match(/\b(?:\w+_acres|acres_to_treat)\b(?:::text)?/g)!;
    expect(names.length).toBeGreaterThanOrEqual(14);
    expect(names.filter((name) => !name.endsWith('::text'))).toEqual([]);
  });
  it('acres a hair below the log are still said to be below it', async () => {
    const r = await review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: '30.00000000000000000001' }])] });
    expect(confirmAcresMessage(r, checkAcres(r, { a: '30' }), '2026-12-23')).toContain('Total 30 of 80 planned acres. This is less than the 30.00000000000000000001 acres logged.');
    const hair = await review({ job_applied_records: [pass('p1', [{ field_id: 'a', applied_acres: '30' }])] });
    expect(confirmAcresMessage(hair, checkAcres(hair, { a: '29.99999999999999999999' }), '2026-12-23')).toContain('Total 29.99999999999999999999 of 80 planned acres. This is less than the 30 acres logged.');
    expect(confirmAcresMessage(r, checkAcres(r, loggedAcres(r)), '2026-12-23')).not.toContain('less than');
  });
  // The API returns at most 1,000 rows of a list and does not say that it stopped.
  it('a list at the row limit is not taken for the whole list', async () => {
    const rows = <T,>(n: number, row: (i: number) => T) => Array.from({ length: n }, (_, i) => row(i));
    const said = /cannot be completed here/;
    await expect(review({ job_fields: rows(1000, (i) => field(`f${i}`, 1)) })).rejects.toThrow(said);
    await expect(review({ job_chemicals: rows(1000, (i) => ({ id: `c${i}`, quantity: 0 })) })).rejects.toThrow(said);
    await expect(review({ job_applied_records: rows(1000, (i) => pass(`p${i}`, [])) })).rejects.toThrow(said);
    await expect(review({ job_applied_records: [pass('p1', rows(1000, () => ({ field_id: 'a', applied_acres: 0 })))] })).rejects.toBeInstanceOf(CompletionAcresUnreadableError);
    expect((await review({ job_fields: rows(999, (i) => field(`f${i}`, 1)) })).fields).toHaveLength(999);
  });
  it('a tiny plan is suggested as plain digits', async () => {
    const r = await review({ job_fields: [field('a', 0.0000001)] });
    expect(suggestAcres(r)).toEqual({ a: '0.0000001' });
    expect(checkAcres(r, suggestAcres(r)).errors).toEqual({});
  });
});
