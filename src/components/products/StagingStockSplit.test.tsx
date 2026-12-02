import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import StagingStockSplit from './StagingStockSplit';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/db', () => ({
  assertRpcResult: (data: unknown) => data,
  supabaseUntyped: { rpc },
}));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const fixture = 'Fake Gen Blazer Shared 1a2b3c4d 5 gal';
const stagingDb = 'https://fsnjredpmakbmhwowjjt.supabase.co';
const button = (productName = fixture, onStockChanged = vi.fn()) => render(
  <MemoryRouter><StagingStockSplit productId="test-product" profileId="test-admin" productName={productName}
    disabled={false} onStockChanged={onStockChanged} /></MemoryRouter>,
);
const openSplit = () => fireEvent.click(screen.getByRole('button', { name: 'Split stock…' }));

afterEach(() => {
  rpc.mockReset();
  vi.unstubAllEnvs();
});

describe('staging stock split button', () => {
  it('shows the button only for a marked item on the actual staging project', () => {
    vi.stubEnv('VITE_SUPABASE_URL', stagingDb);
    expect(button().getByRole('button', { name: 'Split stock…' })).toBeVisible();
    expect(button('Gen Blazer 5 gal').container).toBeEmptyDOMElement();
  });

  it.each(['https://other-project.supabase.co', 'http://127.0.0.1:24000',
    'https://fsnjredpmakbmhwowjjt.supabase.co.invalid', ''])('hides the button on %s', (url) => {
    vi.stubEnv('VITE_SUPABASE_URL', url);
    expect(button().container).toBeEmptyDOMElement();
  });

  it('ignores the first preview after closing and opening a newer one', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', stagingDb);
    let finishFirst: (reply: { data: { state: string } }) => void = () => { throw new Error('Preview did not start'); };
    rpc.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
    rpc.mockResolvedValueOnce({ data: { state: 'completed', po_id: 'replacement', po_number: 'PO-2', lot: 'FAKE-PLAYER', quantity: 60 } });
    button();
    openSplit();
    fireEvent.click(screen.getByText('Close', { exact: true }));
    openSplit();
    expect(await screen.findByRole('link', { name: 'PO-2' })).toHaveAttribute('href', '/purchase-orders/replacement');
    await act(async () => finishFirst({ data: { state: 'unavailable' } }));
    expect(screen.getByRole('link', { name: 'PO-2' })).toBeVisible();
  });

  it('retries the same intent after a lost response and reloads stock after success', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', stagingDb);
    rpc.mockResolvedValueOnce({ data: { state: 'ready', receipt_id: 'source-receipt', target_id: 'target',
      target_name: 'Fake Player', lot: 'FAKE-PLAYER', quantity: 60, shared_before: 100, shared_after: 40, total: 100 } });
    rpc.mockRejectedValueOnce(new Error('Lost response'));
    rpc.mockResolvedValueOnce({ data: { state: 'completed', po_id: 'replacement', po_number: 'PO-2', lot: 'FAKE-PLAYER', quantity: 60 } });
    const reload = vi.fn();
    button(fixture, reload);
    openSplit();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm split' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again to check the same split');
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm split' }));
    expect(await screen.findByRole('link', { name: 'PO-2' })).toBeVisible();
    expect(rpc.mock.calls[2]).toEqual(rpc.mock.calls[1]);
    expect(rpc.mock.calls[2]).toEqual(['split_staging_fixture_stock', {
      p_source_product_id: 'test-product', p_receipt_id: 'source-receipt', p_target_id: 'target',
      p_expected_shared_qty: 100, p_idempotency_key: expect.any(String),
    }]);
    expect(reload).toHaveBeenCalledOnce();
  });
});
