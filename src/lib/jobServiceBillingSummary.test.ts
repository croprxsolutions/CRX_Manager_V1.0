// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  supabase: { from: mockFrom },
  supabaseUntyped: { from: mockFrom },
}));

import * as serviceBilling from './applicationServiceBilling';
import {
  APPLICATION_SERVICE_BILLING_DB_READY,
  loadApplicationServiceBilling,
} from './jobServiceBillingSummary';

function resultChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'maybeSingle']) chain[name] = () => chain;
  chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}

describe('application service billing details', () => {
  it('keeps the feature hidden until the database lane is ready', () => {
    expect(APPLICATION_SERVICE_BILLING_DB_READY).toBe(false);
  });

  it('uses the office billing settings flag, not a copy of it', () => {
    expect(APPLICATION_SERVICE_BILLING_DB_READY).toBe(serviceBilling.APPLICATION_SERVICE_BILLING_DB_READY);
  });

  it('fails soft when the new billing columns are missing', async () => {
    mockFrom.mockReturnValue(resultChain({ data: null, error: { message: 'column bills_customer does not exist' } }));
    await expect(loadApplicationServiceBilling('service-1')).resolves.toEqual({ available: false, billing: null });
  });

  it('fails soft when the service row is missing', async () => {
    mockFrom.mockReturnValue(resultChain({ data: null, error: null }));
    await expect(loadApplicationServiceBilling('service-1')).resolves.toEqual({ available: false, billing: null });
  });

  it('fails soft when the read throws', async () => {
    mockFrom.mockImplementation(() => { throw new Error('network down'); });
    await expect(loadApplicationServiceBilling('service-1')).resolves.toEqual({ available: false, billing: null });
    mockFrom.mockReset();
  });

  it('reads the selected service terms and leaves the vendor name to the batched name lookup', async () => {
    mockFrom.mockReturnValue(resultChain({
      data: { bills_customer: true, outside_vendor_id: 'vendor-1' },
      error: null,
    }));
    await expect(loadApplicationServiceBilling('service-1')).resolves.toEqual({
      available: true,
      billing: { billsCustomer: true, outsideVendorId: 'vendor-1', outsideCompanyName: null },
    });
    expect(mockFrom).toHaveBeenCalledWith('application_services');
  });
});
