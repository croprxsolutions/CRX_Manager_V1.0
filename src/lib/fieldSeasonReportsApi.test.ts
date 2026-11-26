import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBlendReport, loadSeasonAcresReport } from './fieldSeasonReportsApi';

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
  outside_vendor_name: 'V',
};

describe('field season reports API', () => {
  beforeEach(() => dbMocks.rpc.mockReset());

  it('returns unavailable when either report function is not installed', async () => {
    dbMocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } });
    await expect(loadSeasonAcresReport(2027)).resolves.toEqual({ status: 'unavailable', rows: [], skippedCount: 0 });

    dbMocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42883' } });
    await expect(loadBlendReport(2027)).resolves.toEqual({ status: 'unavailable', rows: [], skippedCount: 0 });
  });

  it('passes the season and optional application service to the acres RPC and skips malformed rows', async () => {
    dbMocks.rpc.mockResolvedValueOnce({
      data: [
        { ...validAcresRow, acres: '49', products: [{ product_id: 'product-1', name: 'X', amount: '12.4649', unit: 'gal' }] },
        { ...validAcresRow, work_entry_id: 'work-no-service', application_service_id: null, service_name: null },
        { ...validAcresRow, work_entry_id: '' },
        { ...validAcresRow, work_entry_id: 'work-bad-product', products: [{ product_id: 'p', name: 'X', amount: 'bad', unit: 'gal' }] },
        { ...validAcresRow, work_entry_id: 'work-bad-number', acres: '0x10' },
        null,
      ],
      error: null,
    });

    const result = await loadSeasonAcresReport(2027, 'service-1');

    expect(dbMocks.rpc).toHaveBeenCalledWith('field_season_acres_report', {
      p_season: 2027,
      p_application_service_id: 'service-1',
    });
    expect(result.status).toBe('available');
    expect(result.skippedCount).toBe(4);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      workEntryId: 'work-1',
      customerName: 'Grower 1',
      acres: 49,
      billsCustomer: false,
      products: [{ name: 'X', amount: 12.4649, unit: 'gal' }],
    });
    expect(result.rows[1]).toMatchObject({ applicationServiceId: null, serviceName: null });
  });

  it('passes the season and date range to the blend RPC and skips invalid load rows', async () => {
    dbMocks.rpc.mockResolvedValueOnce({
      data: [
        {
          load_id: 'load-1',
          confirmed_at: '2027-04-12T10:00:00Z',
          vehicle_name: 'Rig 1',
          jobs: [
            { job_id: 'job-1', job_number: 'J-1001', customer_name: 'Grower 1' },
            { job_id: 'job-2', job_number: 'J-1002', customer_name: 'Grower 2' },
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
        },
      ],
      error: null,
    });

    const result = await loadBlendReport(2027, '2027-04-01', '2027-04-30');

    expect(dbMocks.rpc).toHaveBeenCalledWith('field_blend_report', {
      p_season: 2027,
      p_from: '2027-04-01',
      p_to: '2027-04-30',
    });
    expect(result.status).toBe('available');
    expect(result.skippedCount).toBe(3);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      loadId: 'load-1',
      jobs: [{ jobNumber: 'J-1001' }, { jobNumber: 'J-1002' }],
      sourceVendorName: 'Vendor V',
      linkedWorkCount: 2,
      amount: 10.25,
    });
  });
});
