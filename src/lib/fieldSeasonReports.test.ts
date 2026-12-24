import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBlendReport, type BlendReportRow } from './fieldSeasonReportsApi';
import { blendAmountText, blendGrowersText, blendSourceText, blendWorkText } from './fieldSeasonReportFormatting';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./db', async (importOriginal) => ({ ...(await importOriginal<typeof import('./db')>()), supabaseUntyped: { rpc } }));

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
    const badRows = [{ work: undefined }, { amount: '10' }, { load_date: null }, { customer_supplied: null }];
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

describe('blend text', () => {
  it('names the source, each grower once, and work or its absence', () => {
    expect(blendAmountText(blendRow({ amount: 10.12345 }))).toBe('10.1235 gal');
    expect(blendAmountText(blendRow({ amount: 0.00004 }))).toBe('under 0.0001 gal');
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
