// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoaderGetterJob } from '../../lib/loaderWeightsFetch';
import type { WeightUnitFactors } from '../../types';
import { loaderPanelProducts, useLoaderJobWeights } from './loaderPanelWeights';

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  const client = { rpc: mockRpc };
  return { ...actual, supabase: client, supabaseUntyped: client };
});

const jobId = 'job-1';
const units: WeightUnitFactors = { factors: { gal: { kind: 'volume', factor: 1 } }, ambiguous: [] };

function jobWeightsReply(poundsPerGallon: number) {
  const entry: LoaderGetterJob = {
    job_id: jobId,
    found: true,
    current: { 'product-1': { kind: 'density', lb_per_unit: poundsPerGallon, per_unit: 'Gal' } },
  };
  return { data: { read_at: '2026-11-01T12:00:00Z', jobs: [entry], unit_factors: units }, error: null };
}

function pendingJobWeights() {
  let resolveRead!: (reply: ReturnType<typeof jobWeightsReply>) => void;
  const promise = new Promise<ReturnType<typeof jobWeightsReply>>((resolve) => { resolveRead = resolve; });
  return { promise, resolveRead };
}

describe('loaderPanelProducts', () => {
  it('keeps linked rows and drops rows without a product ID', () => {
    const products = loaderPanelProducts([
      { product_name: 'Missing ID', quantity: '6' },
      { product_id: null, product_name: 'No link', quantity: '7' },
      { product_id: '', product_name: 'Empty ID', quantity: '8' },
      { product_id: 'product-1', product_name: 'Test liquid', quantity: '4.5', unit: 'Gal' },
    ]);

    expect(products).toEqual([
      { product_id: 'product-1', product_name: 'Test liquid', total_quantity: 4.5, unit: 'Gal' },
    ]);
  });

  it('maps blank quantities to null and fills in the default product name', () => {
    expect(loaderPanelProducts([{ product_id: 'product-1', product_name: '', quantity: '   ' }])).toEqual([
      { product_id: 'product-1', product_name: 'Product', total_quantity: null, unit: null },
    ]);
  });

});

describe('useLoaderJobWeights', () => {
  beforeEach(() => {
    mockRpc.mockReset();
  });

  it('stays loading without requesting weights at version zero', async () => {
    mockRpc.mockResolvedValue(jobWeightsReply(8));
    const { result } = renderHook(() => useLoaderJobWeights(jobId, 0));

    await act(async () => {});
    expect(result.current).toEqual({ status: 'loading' });
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('hides a completed earlier read while the new version loads', async () => {
    const next = pendingJobWeights();
    mockRpc.mockResolvedValueOnce(jobWeightsReply(8)).mockReturnValueOnce(next.promise);
    const onCommit = vi.fn();
    const { result, rerender } = renderHook(({ version }) => {
      const weights = useLoaderJobWeights(jobId, version);
      useLayoutEffect(() => { onCommit(weights); }, [weights]);
      return weights;
    }, { initialProps: { version: 1 } });

    await waitFor(() => expect(result.current).toEqual({
      status: 'ready', entry: jobWeightsReply(8).data.jobs[0], units,
    }));
    onCommit.mockClear();

    rerender({ version: 2 });
    expect(onCommit).toHaveBeenNthCalledWith(1, { status: 'loading' });
    expect(result.current).toEqual({ status: 'loading' });

    await act(async () => { next.resolveRead(jobWeightsReply(11)); });
    expect(result.current).toEqual({ status: 'ready', entry: jobWeightsReply(11).data.jobs[0], units });
    expect(onCommit).not.toHaveBeenCalledWith({
      status: 'ready', entry: jobWeightsReply(8).data.jobs[0], units,
    });
  });

  it('ignores a late reply after the newer version has loaded', async () => {
    const earlier = pendingJobWeights();
    mockRpc.mockReturnValueOnce(earlier.promise).mockResolvedValueOnce(jobWeightsReply(11));
    const { result, rerender } = renderHook(({ version }) => useLoaderJobWeights(jobId, version), {
      initialProps: { version: 1 },
    });

    expect(mockRpc).toHaveBeenCalledWith('get_loader_worksheet_weights', {
      p_worksheet_ids: null, p_job_ids: [jobId],
    });
    rerender({ version: 2 });
    const newerRead = { status: 'ready', entry: jobWeightsReply(11).data.jobs[0], units };
    await waitFor(() => expect(result.current).toEqual(newerRead));

    await act(async () => { earlier.resolveRead(jobWeightsReply(8)); });
    expect(result.current).toEqual(newerRead);
  });
});
