import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APPLICATION_SERVICE_BILLING_DB_READY,
  loadActiveApplicationServiceVendors,
  readApplicationServiceBilling,
  readApplicationServiceBillingIfReady,
  saveApplicationService,
} from './applicationServiceBilling';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));

vi.mock('./db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    supabase: { from: mocks.from },
    supabaseUntyped: { from: mocks.from, rpc: mocks.rpc },
  };
});

function query(result: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'in', 'is', 'order', 'range']) builder[method] = () => builder;
  builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return builder;
}

beforeEach(() => {
  mocks.from.mockReset();
  mocks.rpc.mockReset();
});

describe('application service billing contract', () => {
  it('pages all non-deleted vendors in name and id order', async () => {
    const vendors = Array.from({ length: 1001 }, (_, index) => ({
      id: `vendor-${String(index).padStart(4, '0')}`,
      name: `Vendor ${String(index).padStart(4, '0')}`,
    }));
    // The protected Customer row: the database refuses it as an outside company.
    const rows = vendors.map((vendor) => ({ ...vendor, is_customer_source: vendor.id === 'vendor-0007' }));
    const ranges: Array<[number, number]> = [];
    const sortKeys: string[] = [];
    let selectedColumns = '';
    let exactCountRequested = false;
    let deletedAtFilter: [string, null] | null = null;
    let pageStart = 0;
    let pageEnd = 0;
    const builder: Record<string, unknown> = {};
    builder.select = (columns: string, options?: { count?: string }) => {
      selectedColumns = columns;
      exactCountRequested = options?.count === 'exact';
      return builder;
    };
    builder.is = (column: string, value: null) => { deletedAtFilter = [column, value]; return builder; };
    builder.order = (key: string) => { sortKeys.push(key); return builder; };
    builder.range = (from: number, to: number) => {
      ranges.push([from, to]);
      pageStart = from;
      pageEnd = to;
      return builder;
    };
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({
      data: rows.slice(pageStart, pageEnd + 1),
      error: null,
      count: vendors.length,
    }).then(resolve);
    mocks.from.mockReturnValue(builder);

    const result = await loadActiveApplicationServiceVendors();

    expect(result).toEqual(vendors.filter((vendor) => vendor.id !== 'vendor-0007'));
    expect(ranges).toContainEqual([0, 999]);
    expect(ranges).toContainEqual([950, 1949]);
    expect(ranges.length).toBeGreaterThan(2);
    expect(selectedColumns).toBe('id, name, is_customer_source');
    expect(exactCountRequested).toBe(true);
    expect(deletedAtFilter).toEqual(['deleted_at', null]);
    expect(sortKeys.length).toBeGreaterThan(2);
    expect(sortKeys.filter((_, index) => index % 2 === 0).every((key) => key === 'name')).toBe(true);
    expect(sortKeys.filter((_, index) => index % 2 === 1).every((key) => key === 'id')).toBe(true);
  });

  it('omits billing fields when the caller says the database is not ready', async () => {
    mocks.rpc.mockResolvedValue({
      data: { success: true, service_id: 'service-1', created: false },
      error: null,
    });

    expect(APPLICATION_SERVICE_BILLING_DB_READY).toBe(true);
    await saveApplicationService({
      p_name: 'Y-Drop Nitrogen',
      p_default_rate_per_acre_cents: 1200,
      p_is_active: true,
      p_sort_order: 4,
      p_vehicle_id: null,
      p_cost_per_acre_cents: null,
      p_service_id: 'service-1',
    }, {
      billsCustomer: false,
      outsideVendorId: null,
      clearOutsideVendor: false,
    }, 'retry-key-1', false);

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_save_application_service', {
      p_name: 'Y-Drop Nitrogen',
      p_default_rate_per_acre_cents: 1200,
      p_is_active: true,
      p_sort_order: 4,
      p_vehicle_id: null,
      p_cost_per_acre_cents: null,
      p_service_id: 'service-1',
      p_idempotency_key: 'retry-key-1',
    });
  });

  it('includes billing fields when the caller confirms the database lane is ready', async () => {
    mocks.rpc.mockResolvedValue({
      data: { success: true, service_id: 'service-1', created: false },
      error: null,
    });

    await saveApplicationService({
      p_name: 'Y-Drop Nitrogen',
      p_default_rate_per_acre_cents: 1200,
      p_is_active: true,
      p_sort_order: 4,
      p_vehicle_id: null,
      p_cost_per_acre_cents: null,
      p_service_id: 'service-1',
    }, {
      billsCustomer: false,
      outsideVendorId: 'vendor-1',
      clearOutsideVendor: false,
    }, 'retry-key-1', true);

    expect(mocks.rpc).toHaveBeenCalledWith('admin_save_application_service', expect.objectContaining({
      p_idempotency_key: 'retry-key-1',
      p_bills_customer: false,
      p_outside_vendor_id: 'vendor-1',
      p_clear_outside_vendor: false,
    }));
  });

  it('refuses a vendor ID paired with clear=true before calling the RPC', async () => {
    await expect(saveApplicationService({
      p_name: 'Y-Drop Nitrogen',
      p_default_rate_per_acre_cents: 1200,
      p_is_active: true,
      p_sort_order: 4,
      p_vehicle_id: null,
      p_cost_per_acre_cents: null,
      p_service_id: 'service-1',
    }, {
      billsCustomer: false,
      outsideVendorId: 'vendor-1',
      clearOutsideVendor: true,
    }, 'retry-key-1')).rejects.toThrow('Cannot set an outside vendor and clear it in the same save.');

    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('returns unavailable when the proposed columns are missing', async () => {
    mocks.from.mockReturnValue(query({
      data: null,
      error: { code: '42703', message: 'column application_services.bills_customer does not exist' },
    }));

    await expect(readApplicationServiceBilling(['service-1'])).resolves.toEqual({
      available: false,
      byServiceId: new Map(),
    });
  });

  it('chunks billing reads by service ID and pages each chunk', async () => {
    const serviceIds = Array.from({ length: 201 }, (_, index) => `service-${index}`);
    const idChunks: string[][] = [];
    const ranges: Array<[number, number]> = [];
    let currentIds: string[] = [];
    let exactCountRequested = false;
    const builder: Record<string, unknown> = {};
    builder.select = (_columns: string, options?: { count?: string }) => {
      exactCountRequested = options?.count === 'exact';
      return builder;
    };
    builder.in = (column: string, ids: string[]) => {
      expect(column).toBe('id');
      currentIds = ids;
      idChunks.push([...ids]);
      return builder;
    };
    builder.order = (column: string) => {
      expect(column).toBe('id');
      return builder;
    };
    builder.range = (from: number, to: number) => {
      ranges.push([from, to]);
      return builder;
    };
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({
      data: currentIds.map((id) => ({
        id,
        bills_customer: true,
        outside_vendor_id: null,
        outside_vendor: null,
      })),
      error: null,
      count: currentIds.length,
    }).then(resolve);
    mocks.from.mockReturnValue(builder);

    const result = await readApplicationServiceBilling(serviceIds);

    expect(result.available).toBe(true);
    expect(result.byServiceId.size).toBe(serviceIds.length);
    expect(idChunks.map((chunk) => chunk.length)).toEqual([200, 1]);
    expect(ranges).toEqual([[0, 999], [0, 999]]);
    expect(exactCountRequested).toBe(true);
  });

  it('marks a short billing read unavailable instead of defaulting missing services', async () => {
    mocks.from.mockReturnValue(query({
      data: [{
        id: 'service-1',
        bills_customer: true,
        outside_vendor_id: null,
        outside_vendor: null,
      }],
      error: null,
      count: 1,
    }));

    await expect(readApplicationServiceBilling(['service-1', 'service-2'])).resolves.toEqual({
      available: false,
      byServiceId: new Map(),
    });
  });

  it('does not query the billing columns when the caller says the database is not ready', async () => {
    await expect(readApplicationServiceBillingIfReady(['service-1'], false)).resolves.toBeNull();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('queries the proposed columns when the caller confirms the database lane is ready', async () => {
    mocks.from.mockReturnValue(query({
      data: null,
      error: { code: '42703', message: 'column application_services.bills_customer does not exist' },
    }));

    await expect(readApplicationServiceBillingIfReady(['service-1'], true)).resolves.toEqual({
      available: false,
      byServiceId: new Map(),
    });
    expect(mocks.from).toHaveBeenCalledWith('application_services');
  });
});
