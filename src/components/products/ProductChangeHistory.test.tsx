import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), untypedFrom: vi.fn(), captureException: vi.fn() }));
vi.mock('../../lib/db', () => ({ supabase: { from: mocks.from }, supabaseUntyped: { from: mocks.untypedFrom } }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: mocks.captureException } }));

import ProductChangeHistory from './ProductChangeHistory';

const changed = {
  id: 2, product_id: 'p1', change_type: 'updated', field_name: 'signal_word',
  old_value: 'Caution', new_value: 'Warning', changed_by: 'u1', changed_by_name: 'Test Admin',
  changed_at: '2026-11-02T15:00:00Z',
};

function returnRows(data: unknown, error: { message: string; code: string } | null = null) {
  const query = {
    select: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.limit.mockResolvedValue({ data, error });
  mocks.from.mockReturnValue(query);
  return query;
}

describe('ProductChangeHistory', () => {
  beforeEach(() => { mocks.from.mockReset(); mocks.untypedFrom.mockReset(); mocks.captureException.mockReset(); });

  it('shows the field label, before and after values, actor and date', async () => {
    const query = returnRows([changed]);
    render(<ProductChangeHistory productId="p1" />);
    const item = await screen.findByRole('listitem');
    expect(within(item).getByText('Test Admin')).toBeInTheDocument();
    expect(within(item).getByText('Signal word').parentElement).toHaveTextContent('Signal word: Caution → Warning');
    expect(within(item).getByText(/11\/2\/2026/)).toBeInTheDocument();
    expect(query.select).toHaveBeenCalledWith('id, product_id, change_type, parent_event_id, field_name, old_value, new_value, changed_by, changed_by_name, changed_at');
    expect(query.limit).toHaveBeenCalledWith(50);
    expect(query.order).toHaveBeenCalledWith('changed_at', { ascending: false });
    expect(query.order).toHaveBeenCalledWith('id', { ascending: false });
  });

  it('shows a created row by System', async () => {
    returnRows([{ ...changed, id: 1, change_type: 'created', field_name: null, old_value: null,
      new_value: null, changed_by: null, changed_by_name: null }]);
    render(<ProductChangeHistory productId="p1" />);
    const item = await screen.findByRole('listitem');
    expect(within(item).getByText('Created')).toBeInTheDocument();
    expect(within(item).getByText('System')).toBeInTheDocument();
  });

  it('shows MSRP cents in dollars and a cleared value as blank', async () => {
    returnRows([{ ...changed, field_name: 'msrp_cents', old_value: '123456', new_value: null }]);
    render(<ProductChangeHistory productId="p1" />);
    expect((await screen.findByText('MSRP')).parentElement).toHaveTextContent('MSRP: $1,234.56 → (blank)');
  });

  it('points admins to the price and cost history cards, and staff see no pointer', async () => {
    returnRows([]);
    const { unmount } = render(<ProductChangeHistory productId="p1" showPriceHistoryNote />);
    expect(await screen.findByText('Price and cost changes are listed in Sell Price History and Cost History.')).toBeInTheDocument();
    unmount();
    render(<ProductChangeHistory productId="p1" />);
    await screen.findByText('No changes recorded yet.');
    expect(screen.queryByText(/Price and cost changes are listed/)).not.toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    returnRows([]);
    render(<ProductChangeHistory productId="p1" />);
    expect(await screen.findByText('No changes recorded yet.')).toBeInTheDocument();
  });

  it('refetches when reloadToken changes', async () => {
    returnRows([]);
    const view = render(<ProductChangeHistory productId="p1" reloadToken={0} />);
    expect(await screen.findByText('No changes recorded yet.')).toBeInTheDocument();
    returnRows([changed]);
    view.rerender(<ProductChangeHistory productId="p1" reloadToken={1} />);
    expect(await screen.findByRole('listitem')).toHaveTextContent('Signal word: Caution → Warning');
    expect(mocks.from).toHaveBeenCalledTimes(2);
  });

  it('shows a field-only description when values are withheld', async () => {
    returnRows([{ ...changed, field_name: 'notes', old_value: null, new_value: null }]);
    render(<ProductChangeHistory productId="p1" />);
    expect(await screen.findByText('Notes changed')).toBeInTheDocument();
    expect(screen.queryByText(/→/)).not.toBeInTheDocument();
  });

  it('shows boolean changes as Yes and No', async () => {
    returnRows([{ ...changed, field_name: 'is_active', old_value: 'true', new_value: 'false' }]);
    render(<ProductChangeHistory productId="p1" />);
    expect((await screen.findByText('Active')).parentElement).toHaveTextContent('Active: Yes → No');
  });

  it('explains the 50-row limit', async () => {
    returnRows(Array.from({ length: 50 }, (_, index) => ({ ...changed, id: index + 1 })));
    render(<ProductChangeHistory productId="p1" />);
    expect(await screen.findByText('Showing the newest 50 changes.')).toBeInTheDocument();
  });

  it('reports a failed read without exposing the database error and retries', async () => {
    returnRows(null, { message: 'private database detail', code: '42501' });
    render(<ProductChangeHistory productId="p1" />);
    expect(await screen.findByText('Change history could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('private database detail')).not.toBeInTheDocument();
    expect(mocks.captureException).toHaveBeenCalledOnce();
    expect(mocks.captureException.mock.calls[0][0]).toBeInstanceOf(Error);
    returnRows([changed]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('listitem')).toHaveTextContent('Signal word: Caution → Warning'));
    expect(mocks.from).toHaveBeenCalledTimes(2);
  });

  function returnParentEvents(data: unknown, error: { message: string; code: string } | null = null) {
    const query = { select: vi.fn(), in: vi.fn() };
    query.select.mockReturnValue(query);
    query.in.mockResolvedValue({ data, error });
    mocks.untypedFrom.mockReturnValue(query);
    return query;
  }
  const parentCopy = { ...changed, id: 3, change_type: 'parent_copy', parent_event_id: 41, field_name: 'rate_per_acre', old_value: '13', new_value: '14' };

  it('names the parent on a parent copy, with one read of the parent events', async () => {
    returnRows([parentCopy, changed]);
    const events = returnParentEvents([{ id: 41, product_parents: { name: 'Atrazine 4L' } }]);
    render(<ProductChangeHistory productId="p1" />);
    const items = await screen.findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Changed on parent Atrazine 4L: Rate per acre: 13 → 14');
    expect(items[1]).toHaveTextContent('Signal word: Caution → Warning');
    expect(items[1]).not.toHaveTextContent('Changed on parent');
    expect(mocks.untypedFrom).toHaveBeenCalledWith('product_parent_events');
    expect(events.in).toHaveBeenCalledWith('id', [41]);
  });

  it('shows a parent copy without the name when the parent read fails', async () => {
    returnRows([parentCopy]);
    returnParentEvents(null, { message: 'denied', code: '42501' });
    render(<ProductChangeHistory productId="p1" />);
    expect(await screen.findByRole('listitem')).toHaveTextContent('Changed on parent: Rate per acre: 13 → 14');
    expect(mocks.captureException).toHaveBeenCalledOnce();
  });

  it('does not read parent events when no row is a parent copy', async () => {
    returnRows([changed]);
    render(<ProductChangeHistory productId="p1" />);
    await screen.findByRole('listitem');
    expect(mocks.untypedFrom).not.toHaveBeenCalled();
  });

  it('a failed refresh keeps the rows, says they may be out of date, and recovers', async () => {
    returnRows([changed]);
    const view = render(<ProductChangeHistory productId="p1" reloadToken={0} />);
    await screen.findByRole('listitem');
    returnRows(null, { message: 'down', code: '500' });
    view.rerender(<ProductChangeHistory productId="p1" reloadToken={1} />);
    expect(await screen.findByText('Could not refresh. This history may be out of date.')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Signal word: Caution → Warning');
    returnRows([{ ...changed, new_value: 'Danger' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('listitem')).toHaveTextContent('Signal word: Caution → Danger'));
    expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument();
  });

  it('a read for a product the screen has left neither looks up parent names nor reports', async () => {
    let release!: (value: { data: unknown; error: null }) => void;
    const held = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn() };
    held.select.mockReturnValue(held); held.eq.mockReturnValue(held); held.order.mockReturnValue(held);
    held.limit.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    mocks.from.mockReturnValueOnce(held);
    const view = render(<ProductChangeHistory productId="p1" />);
    returnRows([changed]);
    view.rerender(<ProductChangeHistory productId="p2" />);
    await screen.findByRole('listitem');
    release({ data: [parentCopy], error: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.untypedFrom).not.toHaveBeenCalled();
    expect(screen.getByRole('listitem')).not.toHaveTextContent('Changed on parent');
  });

  it('a parent-name failure for a product the screen has left is not reported', async () => {
    returnRows([parentCopy]);
    let fail!: (value: { data: null; error: { message: string; code: string } }) => void;
    const events = { select: vi.fn(), in: vi.fn() };
    events.select.mockReturnValue(events);
    events.in.mockReturnValue(new Promise((resolve) => { fail = resolve; }));
    mocks.untypedFrom.mockReturnValue(events);
    const view = render(<ProductChangeHistory productId="p1" />);
    await waitFor(() => expect(events.in).toHaveBeenCalled());
    returnRows([changed]);
    view.rerender(<ProductChangeHistory productId="p2" />);
    await screen.findByRole('listitem');
    fail({ data: null, error: { message: 'denied', code: '42501' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.captureException).not.toHaveBeenCalled();
  });
});
