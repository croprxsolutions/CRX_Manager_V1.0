// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BlendTicketWeights } from '../../lib/blendTicketWeights';
import type { ProductWeightsResult } from '../../lib/productWeights';
import type { WeightUnitFactors } from '../../types';
import { useTicketWeights } from './useTicketWeights';

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  const client = { rpc: mockRpc };
  return { ...actual, supabase: client, supabaseUntyped: client };
});
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const catalogUnits: WeightUnitFactors = {
  factors: { gal: { kind: 'volume', factor: 1 }, lb: { kind: 'weight', factor: 1 } },
  ambiguous: [],
};
const savedHeaderUnits: WeightUnitFactors = {
  factors: { ...catalogUnits.factors, bag: { kind: 'weight', factor: 50 } },
  ambiguous: [],
};
const currentHeaderUnits: WeightUnitFactors = {
  factors: { ...catalogUnits.factors, bag: { kind: 'weight', factor: 55 } },
  ambiguous: [],
};
const header = { total_volume: 100, total_volume_unit: 'Bag' };
const pageLine = { id: 'line-1', product_id: 'product-1', quantity: 2, unit: 'Gal' };
const ticketProps: Parameters<typeof useTicketWeights>[0] = {
  ticketId: 'ticket-1',
  pageRead: { header, lines: [pageLine] },
  lines: [{ ...pageLine, product_name: 'Test liquid', catalogForm: 'liquid' }],
  headerTotal: header.total_volume,
  headerUnit: header.total_volume_unit,
};
const currentRead: ProductWeightsResult = {
  read_at: '2026-11-01T12:00:00Z',
  units: catalogUnits,
  products: {
    'product-1': {
      product_id: 'product-1',
      found: true,
      product_form: 'liquid',
      weight: { kind: 'density', lb_per_unit: 10, per_unit: 'Gal' },
    },
  },
};

function savedRead(ticketId = 'ticket-1', poundsPerGallon = 8): BlendTicketWeights {
  return {
    read_at: currentRead.read_at,
    ticket: header,
    basis_unit_factors: savedHeaderUnits,
    current_unit_factors: currentHeaderUnits,
    retained: {},
    lines: [{
      line_id: pageLine.id,
      product_id: pageLine.product_id,
      line: pageLine,
      weight: {
        blend_ticket_id: ticketId,
        product_id: pageLine.product_id,
        captured_name: 'Test liquid',
        product_form: 'liquid',
        weight_kind: 'density',
        lb_per_unit: poundsPerGallon,
        per_unit: 'Gal',
        unit_factors: savedHeaderUnits,
        source: 'measured',
        value_id: 'weight-1',
        value_reviewed_at: null,
        value_reviewed_by: null,
        value_basis: null,
        none_reason: null,
        captured_how: 'at_save',
        captured_at: currentRead.read_at,
      },
    }],
  };
}

type SavedRpcReply = { data: BlendTicketWeights; error: null };

describe('useTicketWeights', () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockRpc.mockImplementation((name: string) => {
      if (name === 'get_product_weights') return Promise.resolve({ data: currentRead, error: null });
      if (name === 'get_blend_ticket_weights') return Promise.resolve({ data: savedRead(), error: null });
      throw new Error(`Unexpected RPC: ${name}`);
    });
  });

  it.each([
    { changed: 'header', pageRead: { header: { ...header, total_volume: 90 }, lines: [pageLine] } },
    { changed: 'line quantity', pageRead: { header, lines: [{ ...pageLine, quantity: 3 }] } },
  ])('withholds the weights when the saved read disagrees with the page $changed', async ({ pageRead }) => {
    const { result } = renderHook(() => useTicketWeights({
      ...ticketProps,
      pageRead,
      headerTotal: pageRead.header.total_volume,
      lines: [{ ...ticketProps.lines[0], quantity: pageRead.lines[0].quantity }],
    }));

    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    const reason = 'the ticket changed while loading; reload to see them';
    expect(result.current.lines.map((line) => line.text)).toEqual([`Weights unavailable: ${reason}`]);
    expect(result.current.lines[0].mapped.weightLb).toEqual({ refused: true, reason: 'Test liquid: weights unavailable' });
    expect(result.current.total).toBe(`Total product weight not shown: ${reason}`);
    expect(result.current.options).toMatchObject({ unavailable: true });
  });

  it('previews a new ticket with current weights and never requests a saved ticket', async () => {
    const { result } = renderHook(() => useTicketWeights({
      ...ticketProps, ticketId: null, pageRead: null, lines: [{ ...ticketProps.lines[0], id: null }],
    }));

    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(mockRpc.mock.calls).toEqual([['get_product_weights', { p_product_ids: ['product-1'] }]]);
    expect(result.current.lines.map((line) => line.text)).toEqual(['20.00 lb · current approved weight; kept when you save']);
    expect(result.current.total).toBe('Total product weight: 20.00 lb');
    expect(result.current.options).toMatchObject({ headerUnits: catalogUnits });
  });

  it('shows unavailable line and total text when both weight reads fail', async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error('Read failed') });
    const { result } = renderHook(() => useTicketWeights(ticketProps));

    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    expect(mockRpc).toHaveBeenCalledWith('get_product_weights', { p_product_ids: ['product-1'] });
    expect(mockRpc).toHaveBeenCalledWith('get_blend_ticket_weights', { p_blend_ticket_id: 'ticket-1' });
    expect(result.current.lines.map((line) => line.text)).toEqual(['Weights unavailable: weights unavailable']);
    expect(result.current.total).toBe('Total product weight not shown: weights unavailable');
    expect(result.current.options).toMatchObject({ unavailable: true });
  });

  it('shows unavailable for a new ticket when the current weights read fails', async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error('Read failed') });
    const { result } = renderHook(() => useTicketWeights({
      ...ticketProps, ticketId: null, pageRead: null, lines: [{ ...ticketProps.lines[0], id: null }],
    }));

    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    expect(mockRpc.mock.calls).toEqual([['get_product_weights', { p_product_ids: ['product-1'] }]]);
    expect(result.current.options).toMatchObject({ unavailable: true });
  });

  it.each([
    { changed: 'header total', edit: { headerTotal: 110 } },
    { changed: 'header unit', edit: { headerUnit: 'Lb' } },
  ])('uses current header factors after editing the $changed', async ({ edit }) => {
    const { result, rerender } = renderHook(useTicketWeights, { initialProps: ticketProps });

    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.options).toMatchObject({ headerUnits: savedHeaderUnits });
    expect(result.current.lines[0].mapped.weightLb).toEqual({ lb: 16 });

    rerender({ ...ticketProps, ...edit });

    expect(result.current.status).toBe('ready');
    expect(result.current.options).toMatchObject({ headerUnits: currentHeaderUnits });
    expect(result.current.lines[0].mapped.weightLb).toEqual({ lb: 16 });
  });

  it('hides the previous ticket weights as soon as another ticket starts loading', async () => {
    let resolveSecondTicket!: (reply: SavedRpcReply) => void;
    const secondTicketRead = new Promise<SavedRpcReply>((resolve) => { resolveSecondTicket = resolve; });
    mockRpc.mockImplementation((name: string, args: { p_blend_ticket_id?: string }) => {
      if (name === 'get_product_weights') return Promise.resolve({ data: currentRead, error: null });
      if (args.p_blend_ticket_id === 'ticket-2') return secondTicketRead;
      return Promise.resolve({ data: savedRead(), error: null });
    });
    const onCommit = vi.fn();
    const { result, rerender } = renderHook((props) => {
      const weights = useTicketWeights(props);
      useLayoutEffect(() => { onCommit(weights); }, [weights]);
      return weights;
    }, { initialProps: ticketProps });

    await waitFor(() => expect(result.current.total).toBe('Total product weight: 16.00 lb'));
    onCommit.mockClear();

    // The page inputs can match across tickets, so the ticket ID must distinguish their weights.
    rerender({ ...ticketProps, ticketId: 'ticket-2' });
    expect(onCommit).toHaveBeenNthCalledWith(1, {
      status: 'loading', lines: [], total: '', options: { loading: true },
    });
    expect(result.current.status).toBe('loading');

    await act(async () => { resolveSecondTicket({ data: savedRead('ticket-2', 12), error: null }); });
    expect(result.current.total).toBe('Total product weight: 24.00 lb');
    expect(onCommit).not.toHaveBeenCalledWith(expect.objectContaining({ total: 'Total product weight: 16.00 lb' }));
  });
});
