import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIELD_SEASON_REPORTS_DB_READY,
  isMissingRpc,
  loadBlendReport,
  loadSeasonAcresReport,
  reportDateRangeError,
  sumExactAcresToHundredths,
} from './fieldSeasonReportsApi';

const dbMocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./db')>();
  return { ...actual, supabaseUntyped: { rpc: dbMocks.rpc } };
});

const validAcresRow = {
  work_entry_id: 'work-1',
  spray_date: '2027-04-12',
  job_id: 'job-1',
  job_number: 'J-1001',
  customer_id: 'customer-1',
  customer_name: 'Grower 1',
  field_id: 'field-1',
  field_name: 'Field A',
  acres: 49,
  products: [{ product_id: 'product-1', name: 'X', amount: 12.4649, unit: 'gal' }],
  application_service_id: 'service-1',
  service_name: 'Custom applicator',
  bills_customer: false,
  outside_vendor_id: 'vendor-1',
  outside_vendor_name: 'V',
};

const validBlendRow = {
  load_id: 'load-1',
  load_input_id: 'input-1',
  confirmed_at: '2027-04-12T10:00:00Z',
  vehicle_name: 'Rig 1',
  jobs: [],
  linked_work: [],
  product_id: 'product-1',
  product_name: 'Z',
  amount: 10,
  unit: 'gal',
  source_vendor_id: null,
  source_vendor_name: null,
  linked_work_count: 0,
};

function mockPagedRows(rows: unknown[], count: number | null = rows.length) {
  const ranges: Array<[number, number]> = [];
  const orders: string[][] = [];
  dbMocks.rpc.mockImplementation(() => {
    let from = 0;
    let to = Number.POSITIVE_INFINITY;
    const orderedColumns: string[] = [];
    orders.push(orderedColumns);
    const query = {
      order: vi.fn((column: string) => {
        orderedColumns.push(column);
        return query;
      }),
      range: vi.fn((start: number, end: number) => {
        from = start;
        to = end;
        ranges.push([start, end]);
        return query;
      }),
      then: (resolve?: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve({
        data: rows.slice(from, to + 1),
        error: null,
        count,
      }).then(resolve, reject),
    };
    return query as never;
  });
  return { ranges, orders };
}

function mockRpcError(error: { code: string; message: string }) {
  dbMocks.rpc.mockImplementation(() => {
    const query = {
      order: vi.fn(() => query),
      range: vi.fn(() => query),
      then: (resolve?: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve({ data: null, error, count: null }).then(resolve, reject),
    };
    return query as never;
  });
}

describe('field season reports API', () => {
  beforeEach(() => dbMocks.rpc.mockReset());

  it('treats missing report functions as unavailable only before the database lane is ready', () => {
    const pgrstMissing = { code: 'PGRST202', message: 'could not find the function' };
    const postgresMissing = { code: '42883', message: 'function public.field_season_acres_report does not exist' };

    expect(FIELD_SEASON_REPORTS_DB_READY).toBe(false);
    expect(isMissingRpc(pgrstMissing, 'field_season_acres_report')).toBe(true);
    expect(isMissingRpc(postgresMissing, 'field_season_acres_report')).toBe(true);
    expect(isMissingRpc(pgrstMissing, 'field_season_acres_report', true)).toBe(false);
    expect(isMissingRpc(postgresMissing, 'field_season_acres_report', true)).toBe(false);
  });

  it('returns unavailable when the report RPC lookup says it is not installed', async () => {
    mockRpcError({ code: 'PGRST202', message: 'could not find the function' });
    await expect(loadSeasonAcresReport(2027)).resolves.toEqual({ status: 'unavailable', rows: [], skippedCount: 0 });

    mockRpcError({ code: '42883', message: 'function public.field_blend_report does not exist' });
    await expect(loadBlendReport(2027)).resolves.toEqual({ status: 'unavailable', rows: [], skippedCount: 0 });
  });

  it('throws for an unrelated 42883 instead of treating another missing function as an unavailable report', async () => {
    mockRpcError({ code: '42883', message: 'function public.other_report does not exist' });
    await expect(loadSeasonAcresReport(2027)).rejects.toMatchObject({ code: '42883' });
  });

  it('pages a 1,001-row season report to completion and confirms the exact count', async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({ ...validAcresRow, work_entry_id: `work-${index + 1}` }));
    const { ranges, orders } = mockPagedRows(rows);

    const result = await loadSeasonAcresReport(2027);

    expect(result.status).toBe('available');
    expect(result.rows).toHaveLength(1001);
    expect(result.rows[1000].workEntryId).toBe('work-1001');
    expect(ranges).toEqual([[0, 999], [1000, 1999], [0, 999], [1000, 1999]]);
    expect(orders[0]).toEqual(['spray_date', 'work_entry_id']);
  });

  it('fails the report read when PostgREST does not return its exact total', async () => {
    mockPagedRows([validAcresRow], null);

    await expect(loadSeasonAcresReport(2027)).rejects.toMatchObject({ message: 'The report total could not be confirmed.' });
  });

  it('passes the season and optional application service to the acres RPC and skips malformed rows', async () => {
    mockPagedRows([
        { ...validAcresRow, acres: '49', products: [{ product_id: 'product-1', name: 'X', amount: '12.4649', unit: 'gal' }] },
        { ...validAcresRow, work_entry_id: 'work-no-service', application_service_id: null, service_name: null },
        { ...validAcresRow, work_entry_id: '' },
        { ...validAcresRow, work_entry_id: 'work-bad-product', products: [{ product_id: 'p', name: 'X', amount: 'bad', unit: 'gal' }] },
        { ...validAcresRow, work_entry_id: 'work-bad-number', acres: '0x10' },
        null,
      ]);

    const result = await loadSeasonAcresReport(2027, 'service-1');

    expect(dbMocks.rpc).toHaveBeenCalledWith('field_season_acres_report', {
      p_season: 2027,
      p_application_service_id: 'service-1',
    }, { count: 'exact' });
    expect(result.status).toBe('available');
    expect(result.skippedCount).toBe(4);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      workEntryId: 'work-1',
      customerName: 'Grower 1',
      acres: '49',
      acresHundredths: 4900n,
      billsCustomer: false,
      products: [{ name: 'X', amount: 12.4649, unit: 'gal' }],
    });
    expect(result.rows[1]).toMatchObject({ applicationServiceId: null, serviceName: null });
  });

  it('keeps only the first row for duplicate work entries and counts later copies as skipped', async () => {
    mockPagedRows([
      { ...validAcresRow, acres: '110' },
      { ...validAcresRow, acres: '110' },
    ]);

    const result = await loadSeasonAcresReport(2027);

    expect(result.status).toBe('available');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ acres: '110', acresHundredths: 11000n });
    expect(result.skippedCount).toBe(1);
  });

  it('skips acres rows with impossible spray dates', async () => {
    mockPagedRows([{ ...validAcresRow, spray_date: '2027-02-30' }]);

    const result = await loadSeasonAcresReport(2027);

    expect(result.rows).toHaveLength(0);
    expect(result.skippedCount).toBe(1);
  });

  it('preserves decimal acre strings and rounds them half-up to integer hundredths', async () => {
    mockPagedRows([{ ...validAcresRow, acres: '1.005' }]);

    const result = await loadSeasonAcresReport(2027);

    expect(result.status).toBe('available');
    expect(result.rows[0]).toMatchObject({ acres: '1.005', acresHundredths: 101n });
  });

  it('sums exact decimal acres before rounding the total once to hundredths', () => {
    expect(sumExactAcresToHundredths(['49.004', '10.004'])).toBe(5901n);
  });

  it('rejects invalid and inverted report date ranges', () => {
    expect(reportDateRangeError('2027-02-30', '')).toBe('From must be on or before To.');
    expect(reportDateRangeError('', '2027-02-30')).toBe('From must be on or before To.');
    expect(reportDateRangeError('2027-04-30', '2027-04-01')).toBe('From must be on or before To.');
    expect(reportDateRangeError('2027-04-01', '2027-04-30')).toBeNull();
  });

  it('keeps acre rows without an assigned field and gives them a clear field label', async () => {
    mockPagedRows([{ ...validAcresRow, field_id: null, field_name: null, note: 'Spray access was blocked', acres: '12.25' }]);

    const result = await loadSeasonAcresReport(2027);

    expect(result.status).toBe('available');
    expect(result.skippedCount).toBe(0);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ fieldId: null, fieldName: 'Field not assigned yet', note: 'Spray access was blocked', acres: '12.25' });
  });

  it('skips assigned acre rows without a usable field name', async () => {
    mockPagedRows([
      { ...validAcresRow, work_entry_id: 'work-null-name', field_name: null },
      { ...validAcresRow, work_entry_id: 'work-blank-name', field_name: '   ' },
    ]);

    const result = await loadSeasonAcresReport(2027);

    expect(result.rows).toHaveLength(0);
    expect(result.skippedCount).toBe(2);
  });

  it('parses linked work, accepts an empty array, and skips malformed linked work', async () => {
    const missingArrayRow = { ...validBlendRow, load_input_id: 'input-missing-array' };
    Reflect.deleteProperty(missingArrayRow, 'linked_work');
    mockPagedRows([
      {
        ...validBlendRow,
        load_input_id: 'input-linked',
        linked_work: [
          { work_entry_id: 'work-1', field_name: 'Field A', spray_date: '2027-04-11' },
          { work_entry_id: 'work-2', field_name: null, spray_date: '2027-04-12' },
        ],
        linked_work_count: 2,
      },
      { ...validBlendRow, load_input_id: 'input-empty' },
      missingArrayRow,
      { ...validBlendRow, load_input_id: 'input-non-array', linked_work: null },
      { ...validBlendRow, load_input_id: 'input-missing-date', linked_work: [{ work_entry_id: 'work-missing-date', field_name: 'Field A' }] },
      { ...validBlendRow, load_input_id: 'input-missing-id', linked_work: [{ field_name: null, spray_date: '2027-04-12' }] },
    ]);

    const result = await loadBlendReport(2027);

    expect(result.rows).toHaveLength(2);
    expect(result.skippedCount).toBe(4);
    expect(result.rows[0].linkedWork).toEqual([
      { workEntryId: 'work-1', fieldName: 'Field A', sprayDate: '2027-04-11' },
      { workEntryId: 'work-2', fieldName: null, sprayDate: '2027-04-12' },
    ]);
    expect(result.rows[1].linkedWork).toEqual([]);
  });

  it('skips blend rows when linked-work count disagrees with the linked-work list', async () => {
    const linkedWork = [{ work_entry_id: 'work-1', field_name: 'Field A', spray_date: '2027-04-11' }];
    mockPagedRows([
      { ...validBlendRow, load_input_id: 'input-count-too-high', linked_work_count: 1, linked_work: [] },
      { ...validBlendRow, load_input_id: 'input-count-too-low', linked_work_count: 0, linked_work: linkedWork },
      { ...validBlendRow, load_input_id: 'input-consistent-empty', linked_work_count: 0, linked_work: [] },
    ]);

    const result = await loadBlendReport(2027);

    expect(result.status).toBe('available');
    expect(result.skippedCount).toBe(2);
    expect(result.rows.map((row) => row.loadInputId)).toEqual(['input-consistent-empty']);
  });

  it('passes the season and date range to the blend RPC and skips invalid load rows', async () => {
    const { orders } = mockPagedRows([
        {
          load_id: 'load-1',
          load_input_id: 'input-1',
          confirmed_at: '2027-04-12T10:00:00Z',
          vehicle_name: 'Rig 1',
          jobs: [
            { job_id: 'job-1', job_number: 'J-1001', customer_id: 'customer-1', customer_name: 'Grower 1' },
            { job_id: 'job-2', job_number: 'J-1002', customer_id: 'customer-2', customer_name: 'Grower 2' },
          ],
          linked_work: [
            { work_entry_id: 'work-1', field_name: 'Field A', spray_date: '2027-04-11' },
            { work_entry_id: 'work-2', field_name: null, spray_date: '2027-04-12' },
          ],
          product_id: 'product-1',
          product_name: 'Z',
          amount: '10.25',
          unit: 'gal',
          source_vendor_id: 'vendor-1',
          source_vendor_name: 'Vendor V',
          linked_work_count: '2',
        },
        { load_id: 'bad-load', linked_work_count: -1 },
        { load_id: 'non-decimal-count', linked_work_count: '0x2' },
        {
          load_id: 'bad-time', confirmed_at: 'not a time', jobs: [], product_id: 'p', product_name: 'Z',
          amount: 1, unit: 'gal', source_vendor_id: null, source_vendor_name: null, linked_work_count: 0,
          linked_work: [],
        },
      ]);

    const result = await loadBlendReport(2027, '2027-04-01', '2027-04-30');

    expect(dbMocks.rpc).toHaveBeenCalledWith('field_blend_report', {
      p_season: 2027,
      p_from: '2027-04-01',
      p_to: '2027-04-30',
    }, { count: 'exact' });
    expect(result.status).toBe('available');
    expect(result.skippedCount).toBe(3);
    expect(orders[0]).toEqual(['confirmed_at', 'load_id', 'product_id', 'source_vendor_id', 'load_input_id']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      loadId: 'load-1',
      loadInputId: 'input-1',
      jobs: [{ jobNumber: 'J-1001' }, { jobNumber: 'J-1002' }],
      sourceVendorName: 'Vendor V',
      linkedWorkCount: 2,
      linkedWork: [
        { workEntryId: 'work-1', fieldName: 'Field A', sprayDate: '2027-04-11' },
        { workEntryId: 'work-2', fieldName: null, sprayDate: '2027-04-12' },
      ],
      amount: 10.25,
    });
  });

  it('skips blend rows unless source_vendor_id is explicitly null or a non-empty string', async () => {
    const crxStockRow = {
      load_id: 'load-crx', load_input_id: 'input-crx', confirmed_at: '2027-04-12T10:00:00Z', vehicle_name: null, jobs: [],
      linked_work: [],
      product_id: 'product-1', product_name: 'Z', amount: 10, unit: 'gal',
      source_vendor_id: null, source_vendor_name: null, linked_work_count: 0,
    };
    const missingSourceRow = { ...crxStockRow, load_id: 'load-missing-source' };
    Reflect.deleteProperty(missingSourceRow, 'source_vendor_id');
    mockPagedRows([
      crxStockRow,
      missingSourceRow,
      { ...crxStockRow, load_id: 'load-non-string-source', source_vendor_id: 42 },
      { ...crxStockRow, load_id: 'load-empty-source', source_vendor_id: '  ' },
    ]);

    const result = await loadBlendReport(2027);

    expect(result.status).toBe('available');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].sourceVendorId).toBeNull();
    expect(result.skippedCount).toBe(3);
  });
});
