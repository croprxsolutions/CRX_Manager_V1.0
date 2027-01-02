import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../types';

const { mockRpc, mockToast } = vi.hoisted(() => ({ mockRpc: vi.fn(), mockToast: vi.fn() }));
vi.mock('../../lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/db')>()),
  supabase: { rpc: mockRpc },
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

import NoCostItemPanel from './NoCostItemPanel';

const water = {
  id: 'p1', product_name: 'Water', unit_size: 'Gal', current_cost: 0, no_cost_eligible: true, no_cost_item: false,
  tier1_price: 0, tier2_price: 0, tier3_price: 0,
} as unknown as Product;

function submit(reason: string) {
  const onMarked = vi.fn();
  render(<NoCostItemPanel product={water} profileId="u1" busy={false} onMarked={onMarked} />);
  fireEvent.click(screen.getByRole('button', { name: 'Mark as no-cost item' }));
  fireEvent.change(screen.getByPlaceholderText('Why does it have no cost?'), { target: { value: reason } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark permanently' }));
  return onMarked;
}

describe('marking a no-cost item', () => {
  beforeEach(() => { mockRpc.mockReset(); mockToast.mockReset(); });

  it('reports success only when the server confirms this product is marked', async () => {
    mockRpc.mockResolvedValue({ data: { product_id: 'p1', no_cost_item: true }, error: null });
    const onMarked = submit('free from the well');
    await waitFor(() => expect(onMarked).toHaveBeenCalled());
    expect(mockToast).toHaveBeenCalledWith('success', 'Water is now a no-cost item');
  });

  it.each([
    ['an empty reply', { data: {}, error: null }],
    ['a dropped connection', { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }],
  ])('says the mark may have saved, and names the product, after %s; a retry reuses the same key', async (_name, reply) => {
    mockRpc.mockResolvedValue(reply);
    const onMarked = submit('free from the well');
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/Could not confirm whether Water Gal was marked/)));
    expect(onMarked).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark permanently' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(2));
    expect(mockRpc.mock.calls[1][1].p_idempotency_key).toBe(mockRpc.mock.calls[0][1].p_idempotency_key);
  });

  it('names the product when the database refuses', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'NO_COST_ITEM_NOT_NEW: Water existed before no-cost items.', code: 'P0001' } });
    submit('free from the well');
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Water Gal: Nothing was saved. Water existed before no-cost items.'));
  });

  it('keeps an over-long reason on screen instead of sending it', () => {
    submit('x'.repeat(501));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('500 characters'));
    expect(mockRpc).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Why does it have no cost?')).toHaveValue('x'.repeat(501));
  });

  it('counts an emoji as one character, as the database does', async () => {
    mockRpc.mockResolvedValue({ data: { product_id: 'p1', no_cost_item: true }, error: null });
    submit(`a${'😀'.repeat(250)}`);
    await waitFor(() => expect(mockRpc).toHaveBeenCalled());
  });
});
