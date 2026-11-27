import { describe, expect, it, vi } from 'vitest';

const { mockFrom, mockRpc } = vi.hoisted(() => ({ mockFrom: vi.fn(), mockRpc: vi.fn() }));
vi.mock('./db', () => ({
  supabaseUntyped: { from: mockFrom, rpc: mockRpc },
  assertRpcResult: <T>(data: unknown): T => {
    if (data === null || data === undefined) throw new Error('RPC returned no data');
    return data as T;
  },
}));

import {
  FIELD_SOURCED_FROM_DB_READY,
  TODO_CONFIRM_BATCH_CHEMICAL_SOURCE_INVALID_PREFIX,
  TODO_CONFIRM_BATCH_JOB_MUST_BE_BORN_OPEN_PREFIX,
  batchCustomerSuppliedLineNeedsVendor,
  batchCustomerSuppliedLineVendorError,
  isBatchVendorSourcedLine,
  isJobChemicalNonBillable,
  jobSourceVendorLabel,
  jobStockPathForSourcing,
  jobSupportsVendorSourcing,
  loadFieldVendorNames,
  loadNewJobStockPath,
  loadJobChemicalSources,
  loadJobStockPath,
  sourceReadBlocksJobSave,
} from './jobSourcedFrom';

function resultChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const method = () => chain;
  for (const name of ['select', 'eq', 'in', 'limit', 'maybeSingle']) chain[name] = method;
  const promise = Promise.resolve(result);
  chain.then = promise.then.bind(promise);
  chain.catch = promise.catch.bind(promise);
  return chain;
}

describe('job sourced-from readiness', () => {
  it('keeps the feature disabled until the database lane is ready', () => {
    expect(FIELD_SOURCED_FROM_DB_READY).toBe(false);
  });

  it('keeps batch, at-completion, and unknown paths distinct', () => {
    const unavailable = { available: false, path: null } as const;
    const batchPath = { available: true, path: 'batch' } as const;
    const atCompletionPath = { available: true, path: 'at_completion' } as const;
    expect(jobStockPathForSourcing(null, unavailable, batchPath)).toBe(batchPath);
    expect(jobStockPathForSourcing(null, unavailable, atCompletionPath)).toBe(atCompletionPath);
    expect(jobStockPathForSourcing(null, unavailable, unavailable)).toBe(unavailable);
    expect(jobStockPathForSourcing('job-1', unavailable, batchPath)).toBe(unavailable);
    expect(TODO_CONFIRM_BATCH_CHEMICAL_SOURCE_INVALID_PREFIX).toBe('BATCH_CHEMICAL_SOURCE_INVALID');
    expect(TODO_CONFIRM_BATCH_JOB_MUST_BE_BORN_OPEN_PREFIX).toBe('BATCH_JOB_MUST_BE_BORN_OPEN');

    const newJobPath = jobStockPathForSourcing(null, unavailable, batchPath);
    expect(jobSupportsVendorSourcing(true, true, newJobPath)).toBe(true);
    expect(jobSupportsVendorSourcing(false, true, newJobPath)).toBe(false);
    expect(batchCustomerSuppliedLineNeedsVendor(newJobPath, true, null)).toBe(true);
    expect(batchCustomerSuppliedLineVendorError(newJobPath, true, null))
      .toBe('choose a vendor for this customer-supplied line on a batch job');
    expect(batchCustomerSuppliedLineVendorError(newJobPath, true, 'vendor-1')).toBeNull();
  });

  it('blocks only a known batch customer-supplied line without a vendor', () => {
    expect(batchCustomerSuppliedLineNeedsVendor({ available: false, path: null }, true, null)).toBe(false);
    expect(batchCustomerSuppliedLineNeedsVendor({ available: true, path: 'at_completion' }, true, null)).toBe(false);
    expect(batchCustomerSuppliedLineNeedsVendor({ available: true, path: 'batch' }, true, null)).toBe(true);
    expect(batchCustomerSuppliedLineNeedsVendor({ available: true, path: 'batch' }, true, 'vendor-1')).toBe(false);
  });

  it('supports vendor sourcing only for an office batch job with a known stock path', () => {
    expect(jobSupportsVendorSourcing(true, true, { available: true, path: 'batch' })).toBe(true);
    expect(jobSupportsVendorSourcing(true, true, { available: true, path: 'at_completion' })).toBe(false);
    expect(jobSupportsVendorSourcing(true, true, { available: false, path: null })).toBe(false);
    expect(jobSupportsVendorSourcing(false, true, { available: true, path: 'batch' })).toBe(false);
    expect(jobSupportsVendorSourcing(true, false, { available: true, path: 'batch' })).toBe(false);
  });

  it('counts a vendor-sourced chemical as non-billable only on a ready batch job', () => {
    const batch = { available: true, path: 'batch' } as const;
    const atCompletion = { available: true, path: 'at_completion' } as const;
    const unknown = { available: false, path: null } as const;
    expect(isBatchVendorSourcedLine(true, batch, 'vendor-1')).toBe(true);
    expect(isBatchVendorSourcedLine(true, atCompletion, 'vendor-1')).toBe(false);
    expect(isBatchVendorSourcedLine(true, unknown, 'vendor-1')).toBe(false);
    expect(isBatchVendorSourcedLine(false, batch, 'vendor-1')).toBe(false);
    expect(isJobChemicalNonBillable(true, atCompletion, true, null)).toBe(true);
  });

  it('blocks batch jobs, new jobs with an unknown path, and any non-at_completion job whose saved sources are unread', () => {
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: false,
      chemicalSourcesAvailable: false,
      stockPath: { available: true, path: 'batch' },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: false,
      chemicalSourcesAvailable: true,
      stockPath: { available: true, path: 'batch' },
      vendorListAvailable: true,
    })).toBe(false);
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: false,
      chemicalSourcesAvailable: true,
      stockPath: { available: true, path: 'batch' },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: false,
      chemicalSourcesAvailable: false,
      stockPath: { available: true, path: 'at_completion' },
      vendorListAvailable: false,
    })).toBe(false);
    // Existing job, path unknown, saved sources unread: saving would send null vendors.
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: false,
      chemicalSourcesAvailable: false,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: false,
      chemicalSourcesAvailable: true,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(false);
    expect(sourceReadBlocksJobSave(true, true, {
      isNew: true,
      chemicalSourcesAvailable: false,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(false, true, {
      isNew: true,
      chemicalSourcesAvailable: false,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(false);
    expect(sourceReadBlocksJobSave(true, false, {
      isNew: true,
      chemicalSourcesAvailable: false,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(false);
  });

  it('reports an unavailable stock path when the column read fails', async () => {
    mockFrom.mockReturnValue(resultChain({ data: null, error: { message: 'column stock_path does not exist' } }));
    await expect(loadJobStockPath('job-1')).resolves.toEqual({ available: false, path: null });
  });

  it('loads a new job stock path through the no-argument reader and rejects unknown results', async () => {
    mockRpc.mockResolvedValueOnce({ data: 'batch', error: null });
    await expect(loadNewJobStockPath()).resolves.toEqual({ available: true, path: 'batch' });
    expect(mockRpc).toHaveBeenLastCalledWith('get_new_job_stock_path');

    mockRpc.mockResolvedValueOnce({ data: 'at_completion', error: null });
    await expect(loadNewJobStockPath()).resolves.toEqual({ available: true, path: 'at_completion' });

    mockRpc.mockResolvedValueOnce({ data: 'unknown', error: null });
    await expect(loadNewJobStockPath()).resolves.toEqual({ available: false, path: null });
    mockRpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(loadNewJobStockPath()).resolves.toEqual({ available: false, path: null });
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'read failed' } });
    await expect(loadNewJobStockPath()).resolves.toEqual({ available: false, path: null });
  });

  it('reports chemical source data unavailable when the new column is missing', async () => {
    mockFrom.mockReturnValue(resultChain({ data: null, error: { message: 'column source_vendor_id does not exist' } }));
    await expect(loadJobChemicalSources('job-1')).resolves.toEqual({ available: false, sourcesByChemicalId: {} });
  });

  it('loads source IDs for existing lines and keeps null distinct from an unavailable read', async () => {
    mockFrom.mockReturnValue(resultChain({
      data: [
        { id: 'chemical-1', source_vendor_id: 'vendor-1' },
        { id: 'chemical-2', source_vendor_id: null },
      ],
      error: null,
    }));
    await expect(loadJobChemicalSources('job-1')).resolves.toEqual({
      available: true,
      sourcesByChemicalId: { 'chemical-1': 'vendor-1', 'chemical-2': null },
    });
  });

  it('resolves saved and archived vendor names in one deduped RPC read', async () => {
    mockRpc.mockResolvedValue({ data: [
      { id: 'vendor-1', name: 'Old Supplier', archived: true },
      { id: 'vendor-2', name: 'Current Supplier', archived: false },
    ], error: null });
    const read = await loadFieldVendorNames(['vendor-1', 'vendor-2', 'vendor-1', null]);
    expect(read).toEqual({ available: true, vendors: [
      { id: 'vendor-1', name: 'Old Supplier', archived: true },
      { id: 'vendor-2', name: 'Current Supplier', archived: false },
    ] });
    expect(mockRpc).toHaveBeenLastCalledWith('get_field_vendor_names', { p_vendor_ids: ['vendor-1', 'vendor-2'] });
    expect(jobSourceVendorLabel(read.vendors[0])).toBe('Old Supplier (archived)');
  });

  it('treats a failed vendor-name lookup as unavailable for the label', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'RPC denied' } });
    await expect(loadFieldVendorNames(['vendor-1'])).resolves.toEqual({ available: false, vendors: [] });
  });

  it('treats a successful RPC that omits a linked vendor as unavailable', async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    await expect(loadFieldVendorNames(['vendor-1'])).resolves.toEqual({ available: false, vendors: [] });
  });
});
