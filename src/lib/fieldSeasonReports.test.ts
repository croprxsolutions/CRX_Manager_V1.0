import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBlendReport, loadSeasonAcresReport, type BlendOnlyAcres, type BlendReportRow, type HeldPass, type SeasonAcresRow } from './fieldSeasonReportsApi';
import { entriesOf, leftOutCsv, leftOutGroups } from './fieldSeasonLeftOut';
import {
  blendAmountText, blendGrowersText, blendSourceText, blendWorkText, exactAcres, fieldText, groupAcres, nameText, seasonAcresColumns, serviceKey, serviceText,
  tankProductsText, totalAcresText,
} from './fieldSeasonReportFormatting';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./db', async (importOriginal) => ({ ...(await importOriginal<typeof import('./db')>()), supabaseUntyped: { rpc } }));

const service = { application_service_id: 's1', application_service_name: 'Ground', outside_vendor_id: null, outside_vendor_name: null };
const acresRow = (over: Partial<SeasonAcresRow> = {}): SeasonAcresRow => ({
  source: 'crew', record_id: 'r1', record_number: null, application_date: '2026-10-05', job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One', field_name: 'North', note: null,
  acres: 40, products: [{ product_name: 'Herbicide A', quantity: 6, unit: 'gal', customer_supplied: false }], ...service, billed_by_crx: true, ...over,
});
const heldPass = (over: Partial<HeldPass> = {}): HeldPass => ({
  record_id: 'abcdef1234', record_number: null, application_date: '2026-10-05', job_id: 'j2', job_number: 'JOB-2', customer_name: 'Grower Two', field_name: 'South', note: null, acres: 30,
  reason: 'job_open', may_repeat: false, completed_acres_in_totals: 0, ...service, ...over,
});
const ticket = (over: Partial<BlendOnlyAcres> = {}): BlendOnlyAcres => ({
  reason: 'ticket_only', record_number: 'AR-9', application_date: '2026-10-07', job_number: null, customer_name: 'Grower Three', field_name: 'East', acres: 22, ...service, ...over,
});
const blendRow = (over: Partial<BlendReportRow> = {}): BlendReportRow => ({
  load_id: 'l1', load_date: '2026-10-05', vehicle_name: 'Rig 1', jobs: [{ job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One' }],
  work: [{ spray_date: '2026-10-05', job_number: 'JOB-1', field_name: 'North', acres: 40 }], product_name: 'Herbicide A', amount: 10, unit: 'gal',
  sourced_from: 'CRX stock', customer_supplied: false, ...over,
});

beforeEach(() => { rpc.mockReset(); });

describe('reading the blend report', () => {
  it('calls the live function with its real arguments and returns its rows', async () => {
    rpc.mockResolvedValueOnce({ data: { season: 2027, rows: [blendRow()] }, error: null });
    expect(await loadBlendReport(2027, '2026-10-01', null)).toEqual({ denied: false, rows: [blendRow()], readAt: expect.any(Date) });
    expect(rpc).toHaveBeenLastCalledWith('get_field_blend_report', { p_season: 2027, p_from: '2026-10-01', p_to: null });
  });

  it('fails the whole report rather than dropping a row it cannot read', async () => {
    const badRows = [{ work: undefined }, { amount: '10' }, { load_date: null }, { customer_supplied: null }, { load_id: '' }];
    for (const data of [[], {}, ...badRows.map((bad) => ({ rows: [blendRow(), { ...blendRow(), ...bad }] }))]) {
      rpc.mockResolvedValueOnce({ data, error: null });
      await expect(loadBlendReport(2027, null, null)).rejects.toThrow('cannot read');
    }
  });

  it('reports a refused login as denied, and any other error as a failure', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    expect(await loadBlendReport(2027, null, null)).toEqual({ denied: true, rows: [], readAt: expect.any(Date) });
    rpc.mockResolvedValue({ data: null, error: { message: 'connection lost' } });
    await expect(loadBlendReport(2027, null, null)).rejects.toMatchObject({ message: 'connection lost' });
  });
});

describe('reading the season acres report', () => {
  const totals = { acres: 40, totals_by_grower: [{ grower_id: 'g1', grower_name: 'Grower One', acres: 40 }], payer_not_known: [] };
  const byService = [{ ...service, ...totals }];
  const answer = (over: object = {}) => ({ season: 2027, rows: [acresRow()], held: [heldPass()], blend_only: [ticket()], ...totals, totals_by_service: byService, ...over });

  it('shows the database\'s own rows, held passes and blend ticket acres, unchanged and from one call', async () => {
    rpc.mockResolvedValueOnce({ data: answer(), error: null });
    expect(await loadSeasonAcresReport(2027)).toEqual({
      denied: false, rows: [acresRow()], held: [heldPass()], blendOnly: [ticket()], totals: expect.objectContaining(totals), byService, readAt: expect.any(Date) });
    expect(rpc.mock.calls).toEqual([['get_field_season_acres_report', { p_season: 2027 }]]);
  });

  it('fails the whole report rather than dropping a line it cannot read', async () => {
    const product = acresRow().products[0];
    const bad = [
      ...[{ acres: '40' }, { application_date: null }, { products: null }, { products: [{ ...product, customer_supplied: 'false' }] },
        { products: [{ ...product, mixed_sources: true }] }, { grower_name: undefined }, { grower_id: undefined }, { record_number: undefined }, { record_number: '' }, { record_id: '' }, { grower_id: ' ' }, { source: 'other' }]
        .map((over) => ({ rows: [acresRow(), { ...acresRow(), ...over }] })),
      { held: [{ ...heldPass(), reason: 'new_reason' }] }, { held: [{ ...heldPass(), acres: null }] }, { held: [{ ...heldPass(), record_number: undefined }] }, { held: [{ ...heldPass(), completed_acres_in_totals: true }] },
      { blend_only: [{ ...ticket(), record_number: null }] }, { blend_only: [{ ...ticket(), reason: 'new_reason' }] },
      { acres: undefined }, { payer_not_known: [{ reason: null, acres: 1 }] }, { totals_by_grower: [{ grower_id: null, grower_name: 'Check who pays', acres: 1 }] },
      { totals_by_service: [{ ...byService[0], outside_vendor_id: undefined }] }, { totals_by_service: [{ ...byService[0], payer_not_known: undefined }] },
      // the function before 20270504180000 sent neither list
      { held: undefined, blend_only: undefined },
    ];
    for (const over of bad) {
      rpc.mockResolvedValueOnce({ data: answer(over), error: null });
      await expect(loadSeasonAcresReport(2027)).rejects.toThrow('cannot read');
    }
  });

  it('one name saved as only spaces does not hide the rest of either report', async () => {
    const blank = { grower_name: '  ' };
    rpc.mockResolvedValueOnce({ data: answer({ rows: [acresRow(), acresRow(blank)], held: [heldPass({ customer_name: ' ' })], blend_only: [ticket({ customer_name: ' ' })],
      totals_by_grower: [{ grower_id: 'g2', ...blank, acres: 40 }] }), error: null });
    const { rows, held, blendOnly } = await loadSeasonAcresReport(2027);
    expect(rows.map((r) => nameText(r.grower_name))).toEqual(['Grower One', 'Customer name missing']);
    const lines = leftOutGroups(held, blendOnly).flatMap((g) => g.lines.map((l) => l.text));
    expect(lines).toEqual([expect.stringContaining('JOB-2 · Customer name missing · South'), expect.stringContaining('AR-9 · Customer name missing · East')]);
    rpc.mockResolvedValueOnce({ data: { rows: [blendRow({ jobs: [{ job_number: 'JOB-1', grower_id: 'g1', ...blank }] })] }, error: null });
    expect(blendGrowersText((await loadBlendReport(2027, null, null)).rows[0])).toBe('Customer name missing');
  });

  it('reports a refused login as denied, and any other error as a failure', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    expect(await loadSeasonAcresReport(2027)).toEqual({ denied: true, rows: [], held: [], blendOnly: [], byService: [], readAt: expect.any(Date),
      totals: { acres: 0, totals_by_grower: [], payer_not_known: [] } });
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    await expect(loadSeasonAcresReport(2027)).rejects.toMatchObject({ message: 'connection lost' });
  });
});

describe('acres that are not in the totals', () => {
  const groups = leftOutGroups([
    heldPass({ acres: 30 }), heldPass({ acres: 12.5 }), heldPass({ field_name: 'North', acres: 11, may_repeat: true }), heldPass({ field_name: 'North', acres: 11, may_repeat: true }),
    heldPass({ job_number: 'JOB-3', record_number: 'AR-7', reason: 'being_corrected', acres: 50 }),
    heldPass({ job_number: 'JOB-4', reason: 'possible_repeat', may_repeat: true, acres: 20 }),
    heldPass({ job_number: 'JOB-5', reason: 'possible_repeat', may_repeat: true, completed_acres_in_totals: 60, acres: 12.345678 }),
    heldPass({ job_number: 'JOB-6', reason: 'no_field', field_name: null, completed_acres_in_totals: 40, acres: 40 }),
    heldPass({ job_number: 'JOB-7', reason: 'no_field', field_name: null, acres: 35 }),
    heldPass({ job_number: 'JOB-8', reason: 'office_filed_less', completed_acres_in_totals: 30, acres: 40 }),
    heldPass({ job_number: 'JOB-9', reason: 'office_filed_less', acres: 41 }),
  ], [ticket(), ticket({ record_number: 'AR-10' }), ticket({ record_number: 'AR-11', reason: 'may_be_job_acres', field_name: null, acres: 80 })]);

  it('groups them by what the office would do, and marks each pass that may be a repeat', () => {
    const open = (rest: string) => `JOB-2 · Grower Two · ${rest}`;
    const repeat = open('North · 10/05/2026 · Ground · may repeat another pass');
    expect(groups.map((g) => [g.title, g.state, g.lines.map((l) => [l.text, l.acres])])).toEqual([
      ['Job not finished', 'waiting', [[open('South · 10/05/2026 · Ground'), 30], [open('South · 10/05/2026 · Ground'), 12.5], [repeat, 11], [repeat, 11]]],
      ['Job being corrected', 'waiting', [['AR-7 · JOB-3 · Grower Two · South · 10/05/2026 · Ground', 50]]],
      ['May repeat another pass', 'waiting', [['JOB-4 · Grower Two · South · 10/05/2026 · Ground · may repeat another pass', 20]]],
      ['No field named', 'waiting', [['JOB-7 · Grower Two · No field recorded · 10/05/2026 · Ground', 35]]],
      ['Filed from a blend ticket', 'waiting', [['AR-9 · Grower Three · East · 10/07/2026 · Ground', 22], ['AR-10 · Grower Three · East · 10/07/2026 · Ground', 22]]],
      ['Beside Complete Job acres', 'maybe', [
        ['JOB-5 · Grower Two · South · 10/05/2026 · Ground · may repeat another pass · 60.00 ac from Complete Job in the totals beside it', 12.345678],
        ['JOB-6 · Grower Two · No field recorded · 10/05/2026 · Ground · 40.00 ac from Complete Job in the totals beside it', 40]]],
      ['Blend tickets that may match their job', 'maybe', [['AR-11 · Grower Three · No field recorded · 10/07/2026 · Ground', 80]]],
      ['Office filed fewer acres', 'replaced', [
        ['JOB-8 · Grower Two · South · 10/05/2026 · Ground · finished with 30.00 ac', 40],
        ['JOB-9 · Grower Two · South · 10/05/2026 · Ground · finished with 0.00 ac', 41]]],
    ]);
  });

  it('keeps acres that may already be counted apart from those that are not', () => {
    expect(totalAcresText(entriesOf(groups, 'waiting'))).toBe('213.50'); // 42.5 + 22 + 50 + 20 + 35 + 44
    expect(totalAcresText(entriesOf(groups, 'maybe'))).toBe('132.35'); // 12.345678 + 40 + 80
    expect(totalAcresText(entriesOf(groups, 'replaced'))).toBe('81.00'); // 40 + 41
  });

  it('puts every pass in the spreadsheet with its record, exact acres and repeat mark', () => {
    const csv = leftOutCsv(groups);
    expect(csv).toHaveLength(14);
    const sum = (key: string) => csv.reduce((total, line) => total + Number(line[key] ?? 0), 0);
    expect([sum('waiting'), sum('maybe'), sum('replaced')]).toEqual([213.5, 132.345678, 81]);
    expect(csv.filter((line) => line.repeat === 'Yes')).toHaveLength(4);
    expect(csv.filter((line) => line.pass.startsWith('AR-')).map((line) => line.pass)).toEqual(['AR-7', 'AR-9', 'AR-10', 'AR-11']);
    expect(csv.find((line) => line.job === 'JOB-5')).toMatchObject({ pass: 'ABCDEF12', maybe: '12.345678', repeat: 'Yes', completed: '60', field: 'South · 10/05/2026', grower: 'Job for Grower Two' });
    expect(csv.find((line) => line.pass === 'AR-9')).toMatchObject({ job: '', grower: 'Ticket for Grower Three' });
    const passOf = seasonAcresColumns.find((c) => c.key === 'pass')!.text;
    expect([passOf(acresRow({ record_number: 'AR-3' })), passOf(acresRow({ record_id: 'abcdef1234' }))]).toEqual(['AR-3', 'ABCDEF12']);
    expect(csv.every((line) => !('acres' in line) && !('total' in line))).toBe(true);
  });

  it('lists nothing when every pass counted', () => expect(leftOutGroups([], [])).toEqual([]));
});

describe('season acres text and totals', () => {
  it('adds split shares exactly', () => {
    const thirds = [acresRow({ acres: 33.333334 }), acresRow({ acres: 33.333333 }), acresRow({ acres: 33.333333 })];
    expect(totalAcresText(thirds)).toBe('100.00');
    expect(exactAcres(33.333333)).toBe('33.333333');
  });

  it('keeps each custom applicator on its own total, even under one service or one name', () => {
    const rows = [
      acresRow(),
      acresRow({ outside_vendor_id: 'v1', outside_vendor_name: 'Air Co', acres: 10 }),
      acresRow({ outside_vendor_id: 'v2', outside_vendor_name: 'Air Co', acres: 5, job_number: 'JOB-2' }),
      acresRow({ application_service_id: null, application_service_name: null, acres: 1 }),
    ];
    expect(groupAcres(rows, serviceKey, serviceText).map((t) => [t.label, totalAcresText(t.rows)])).toEqual([
      ['Ground', '40.00'], ['Ground · Air Co (job JOB-1)', '10.00'], ['Ground · Air Co (job JOB-2)', '5.00'], ['No service picked', '1.00'],
    ]);
    const sameJob = [acresRow({ record_id: 'aaaa' }), acresRow({ record_id: 'bbbb' })];
    expect(groupAcres(sameJob, (r) => r.record_id, (r) => r.grower_name).map((t) => t.label)).toEqual(['Grower One (job JOB-1) (AAAA)', 'Grower One (job JOB-1) (BBBB)']);
  });

  it('says so when a tank, an amount or a field is missing, and when acres came from Complete Job', () => {
    expect(tankProductsText(acresRow({ products: [] }))).toBe('No tank record');
    expect(tankProductsText(acresRow({ source: 'complete_job', products: [] }))).toBe('From Complete Job, no crew entry');
    expect(tankProductsText(acresRow({ products: [
      { product_name: 'A', quantity: null, unit: null, customer_supplied: null }, { product_name: 'B', quantity: 1234.5, unit: 'gal', customer_supplied: true },
    ] }))).toBe('A amount not known, B 1,234.5 gal (customer supplied)');
    const mixed = { product_name: 'C', quantity: 10, unit: 'gal', customer_supplied: false, mixed_sources: true, customer_quantity: 6 };
    expect(tankProductsText(acresRow({ products: [mixed, { ...mixed, quantity: null, customer_quantity: null }] })))
      .toBe('C 10 gal (6 gal of it customer supplied), C amount not known (part customer supplied)');
    expect(fieldText(acresRow({ field_name: null, note: 'Moved the rig' }))).toBe('No field recorded · Moved the rig');
  });
});

describe('blend text', () => {
  it('names the source, each grower once, and work or its absence', () => {
    expect(blendAmountText(blendRow({ amount: 10.12345 }))).toBe('10.1235 gal');
    expect(blendAmountText(blendRow({ amount: 0.00004 }))).toBe('under 0.0001 gal');
    expect(blendAmountText(blendRow({ amount: 0 }))).toBe('0 gal');
    expect(blendSourceText(blendRow({ customer_supplied: true, sourced_from: '(customer)' }))).toBe('Customer supplied');
    expect(blendSourceText(blendRow({ sourced_from: 'Supply Co' }))).toBe('Supply Co');
    expect(blendGrowersText(blendRow({ jobs: [...blendRow().jobs, { job_number: 'JOB-2', grower_id: 'g1', grower_name: 'Grower One' }] }))).toBe('Grower One');
    expect(blendWorkText(blendRow())).toBe('North 10/05/2026, 40.00 ac');
    expect(blendWorkText(blendRow({ work: [{ ...blendRow().work[0], field_name: null, acres: 1.005 }] }))).toBe('No field recorded 10/05/2026, 1.01 ac');
    expect(blendWorkText(blendRow({ work: [{ ...blendRow().work[0], acres: 1.0049999 }] }))).toBe('North 10/05/2026, 1.00 ac');
    expect(blendWorkText(blendRow({ work: [] }))).toBe('No spraying logged from this load');
    const shared = blendRow({ jobs: [...blendRow().jobs, { job_number: 'JOB-2', grower_id: 'g2', grower_name: 'Grower Two' }] });
    expect(blendWorkText({ ...shared, work: [...shared.work, { ...shared.work[0], job_number: 'JOB-2', acres: 10 }] }))
      .toBe('JOB-1 North 10/05/2026, 40.00 ac; JOB-2 North 10/05/2026, 10.00 ac');
  });
});
