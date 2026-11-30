import { describe, expect, it, vi } from 'vitest';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));
vi.mock('./db', () => ({ supabaseUntyped: { from: mockFrom } }));

import {
  BATCH_APP_RECORD_LOAD_UNKNOWN_WARNING,
  BATCH_APP_RECORD_NO_LOAD_WARNING,
  batchAppRecordLoadWarning,
  FIELD_SOURCED_FROM_DB_READY,
  TODO_CONFIRM_BATCH_CHEMICAL_SOURCE_INVALID_PREFIX,
  TODO_CONFIRM_BATCH_JOB_MUST_BE_BORN_OPEN_PREFIX,
  TODO_CONFIRM_FIELD_BATCH_STOCK_SETTING_KEY,
  batchCustomerSuppliedLineNeedsVendor,
  batchCustomerSuppliedLineVendorError,
  isBatchVendorSourcedLine,
  isJobChemicalNonBillable,
  jobStockPathFromFieldBatchSetting,
  jobStockPathForSourcing,
  jobSupportsVendorSourcing,
  loadSavedJobSourceVendors,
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

  it('maps the exact batch setting value and keeps unknown or saved paths distinct', () => {
    const unavailable = { available: false, path: null } as const;
    const batchPath = { available: true, path: jobStockPathFromFieldBatchSetting('true') } as const;
    const atCompletionPath = { available: true, path: jobStockPathFromFieldBatchSetting('false') } as const;
    expect(TODO_CONFIRM_FIELD_BATCH_STOCK_SETTING_KEY).toBe('field_batch_stock_enabled');
    expect(jobStockPathFromFieldBatchSetting(null)).toBe('at_completion');
    expect(jobStockPathFromFieldBatchSetting(undefined)).toBe('at_completion');
    expect(jobStockPathFromFieldBatchSetting('TRUE')).toBe('at_completion');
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

  it('blocks save when office source data could not be read, but leaves disabled/crew paths alone', () => {
    expect(sourceReadBlocksJobSave(true, true, {
      chemicalSourcesAvailable: false,
      stockPath: { available: true, path: 'batch' },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      chemicalSourcesAvailable: true,
      stockPath: { available: true, path: 'batch' },
      vendorListAvailable: true,
    })).toBe(false);
    expect(sourceReadBlocksJobSave(true, true, {
      chemicalSourcesAvailable: true,
      stockPath: { available: true, path: 'batch' },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      chemicalSourcesAvailable: true,
      stockPath: { available: false, path: null },
      vendorListAvailable: true,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      chemicalSourcesAvailable: true,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(true);
    expect(sourceReadBlocksJobSave(true, true, {
      chemicalSourcesAvailable: true,
      stockPath: { available: true, path: 'at_completion' },
      vendorListAvailable: false,
    })).toBe(false);
    expect(sourceReadBlocksJobSave(false, true, {
      chemicalSourcesAvailable: false,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(false);
    expect(sourceReadBlocksJobSave(true, false, {
      chemicalSourcesAvailable: false,
      stockPath: { available: false, path: null },
      vendorListAvailable: false,
    })).toBe(false);
  });

  it('reports an unavailable stock path when the column read fails', async () => {
    mockFrom.mockReturnValue(resultChain({ data: null, error: { message: 'column stock_path does not exist' } }));
    await expect(loadJobStockPath('job-1')).resolves.toEqual({ available: false, path: null });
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

  it('marks a saved vendor inactive without discarding its ID', async () => {
    mockFrom.mockReturnValue(resultChain({
      data: [{ id: 'vendor-1', name: 'Old Supplier', deleted_at: '2026-11-01T00:00:00Z' }],
      error: null,
    }));
    await expect(loadSavedJobSourceVendors(['vendor-1'])).resolves.toEqual([
      { id: 'vendor-1', name: 'Old Supplier', inactive: true },
    ]);
  });
});

describe('batch application-record load warning (Mason 2026-11-30, Sol r4)', () => {
  function byTable(jobs: { data: unknown; error: unknown }, loads?: { data: unknown; error: unknown }) {
    mockFrom.mockImplementation((table: string) => resultChain(table === 'jobs' ? jobs : loads ?? { data: [], error: null }));
  }

  it('warns when a batch job has no confirmed load yet', async () => {
    byTable({ data: { stock_path: 'batch' }, error: null }, { data: [], error: null });
    await expect(batchAppRecordLoadWarning('job-1')).resolves.toBe(BATCH_APP_RECORD_NO_LOAD_WARNING);
  });

  it('says nothing once a load exists, for at-completion jobs, or with no linked job', async () => {
    byTable({ data: { stock_path: 'batch' }, error: null }, { data: [{ load_id: 'load-1' }], error: null });
    await expect(batchAppRecordLoadWarning('job-1')).resolves.toBeNull();
    byTable({ data: { stock_path: 'at_completion' }, error: null });
    await expect(batchAppRecordLoadWarning('job-1')).resolves.toBeNull();
    await expect(batchAppRecordLoadWarning(null)).resolves.toBeNull();
  });

  it('stays quiet before the migration and warns softly when the load read fails', async () => {
    byTable({ data: null, error: { message: 'column stock_path does not exist' } });
    await expect(batchAppRecordLoadWarning('job-1')).resolves.toBeNull();
    byTable({ data: { stock_path: 'batch' }, error: null }, { data: null, error: { message: 'boom' } });
    await expect(batchAppRecordLoadWarning('job-1')).resolves.toBe(BATCH_APP_RECORD_LOAD_UNKNOWN_WARNING);
  });
});
