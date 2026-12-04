import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn(), captureException: vi.fn() }));
vi.mock('../../lib/db', () => ({ supabase: { from: mocks.from } }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: mocks.captureException } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

import JobLabelCorrectionsNotice from './JobLabelCorrectionsNotice';

const row = { product_id: 'product-1', product_name: 'Atrazine 4L', rei_hours: '12', phi_days: '30', quantity: '8' };
type Row = typeof row;

// Stands in for JobDetail, which holds the dismissal while the Chemicals tab mounts and unmounts.
function Notice({ mounted = true, ...props }: { rows: Row[]; canEdit: boolean; onApply: (next: Row[]) => void; mounted?: boolean }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  return mounted ? <JobLabelCorrectionsNotice {...props} jobId="job-1" dismissedSignature={dismissed} onDismiss={setDismissed} /> : null;
}

const keptAt = '2027-04-17T09:00:00.123456+00:00';

function mockLabelQueries(products: { select: unknown; in: unknown }, keptEpa: string | null = null, notRecorded = false) {
  const data = keptEpa === null && !notRecorded ? []
    : [{ product_id: row.product_id, epa_registration: keptEpa, recorded_at: keptAt, not_recorded: notRecorded }];
  const kept = { select: vi.fn(), eq: vi.fn(), in: vi.fn().mockResolvedValue({ data, count: data.length, error: null }) };
  kept.select.mockReturnValue(kept);
  kept.eq.mockReturnValue(kept);
  const history = { select: vi.fn(), eq: vi.fn(), gt: vi.fn(), order: vi.fn(), limit: vi.fn() };
  history.select.mockReturnValue(history);
  history.eq.mockReturnValue(history);
  history.gt.mockReturnValue(history);
  history.order.mockReturnValue(history);
  history.limit.mockResolvedValue({ data: [], error: null });
  mocks.from.mockImplementation((table: string) => {
    if (table === 'products') return products;
    if (table === 'job_product_epa') return kept;
    if (table === 'product_label_value_history') return history;
    throw new Error(`Unexpected table: ${table}`);
  });
  return { kept, history };
}

function returnLabels(rei_hours: number, error: { message: string } | null = null) {
  const query = { select: vi.fn(), in: vi.fn() };
  query.select.mockReturnValue(query);
  query.in.mockResolvedValue({
    data: error ? null : [{ id: 'product-1', epa_registration: '524-475', rei_hours, phi_days: 30 }],
    error,
  });
  mockLabelQueries(query);
  return query;
}

describe('JobLabelCorrectionsNotice', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the old and new REI with an update button', async () => {
    const query = returnLabels(24);
    render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);

    expect(await screen.findByRole('heading', { name: "Some lines differ from the product's current label" })).toBeInTheDocument();
    expect(screen.getByText('Atrazine 4L — REI: 12 hr → 24 hr')).toBeInTheDocument();
    expect(screen.getByText("Only this open job's lines change, and only after you save. Invoices and restricted-use sale records are never changed.")).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update to current label' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep job values' })).toBeInTheDocument();
    expect(mocks.from).toHaveBeenCalledWith('products');
    expect(query.select).toHaveBeenCalledWith('id, epa_registration, rei_hours, phi_days');
    expect(query.in).toHaveBeenCalledWith('id', ['product-1']);
  });

  it('suppresses the update when the saved job kept a different EPA', async () => {
    const { kept } = mockLabelQueries(returnLabels(24), '100-497-37686');
    await act(async () => { render(<Notice rows={[row]} canEdit onApply={vi.fn()} />); });

    expect(kept.eq).toHaveBeenCalledWith('job_id', 'job-1');
    expect(kept.in).toHaveBeenCalledWith('product_id', ['product-1']);
    expect(screen.queryByRole('button', { name: 'Update to current label' })).not.toBeInTheDocument();
  });

  it('suppresses the update on a sprayed job whose EPA was not recorded', async () => {
    mockLabelQueries(returnLabels(24), '524-475', true);
    await act(async () => { render(<Notice rows={[row]} canEdit onApply={vi.fn()} />); });

    expect(screen.queryByRole('button', { name: 'Update to current label' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not check/)).not.toBeInTheDocument();
  });

  it('suppresses the update after a sprayed product changes EPA A to B and back to A', async () => {
    const { history } = mockLabelQueries(returnLabels(48), '524-475');
    const changes = [{ epa_registration: '524-475' }, { epa_registration: '100-497-37686' }];
    history.limit.mockImplementation(async (size: number) => ({ data: changes.slice(0, size), error: null }));
    await act(async () => { render(<Notice rows={[row]} canEdit onApply={vi.fn()} />); });

    expect(history.eq).toHaveBeenCalledWith('product_id', row.product_id);
    expect(history.gt).toHaveBeenCalledWith('recorded_at', keptAt);
    expect(history.limit).toHaveBeenCalledExactlyOnceWith(1);
    expect(screen.queryByRole('button', { name: 'Update to current label' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not check/)).not.toBeInTheDocument();
  });

  it('updates only the form row and asks the user to save', async () => {
    returnLabels(24);
    const onApply = vi.fn();
    render(<Notice rows={[row]} canEdit onApply={onApply} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Update to current label' }));
    expect(onApply).toHaveBeenCalledWith([{ ...row, rei_hours: '24' }]);
    expect(mocks.toast).toHaveBeenCalledWith('success', 'Label values updated — save the job to keep them.');
  });

  it('Keep job values hides the notice until the correction signature changes', async () => {
    returnLabels(24);
    const onApply = vi.fn();
    const view = render(<Notice rows={[row]} canEdit onApply={onApply} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep job values' }));
    expect(screen.queryByRole('heading', { name: "Some lines differ from the product's current label" })).not.toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();

    view.rerender(<Notice rows={[{ ...row, rei_hours: '10' }]} canEdit onApply={onApply} />);
    expect(screen.getByText('Atrazine 4L — REI: 10 hr → 24 hr')).toBeInTheDocument();
    expect(mocks.from).toHaveBeenCalledTimes(2);
  });

  it('Keep job values survives leaving and returning to the Chemicals tab', async () => {
    returnLabels(24);
    const view = render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep job values' }));

    view.rerender(<Notice rows={[row]} canEdit onApply={vi.fn()} mounted={false} />);
    view.rerender(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    await waitFor(() => expect(mocks.from).toHaveBeenCalledTimes(4));
    expect(screen.queryByRole('heading', { name: "Some lines differ from the product's current label" })).not.toBeInTheDocument();
  });

  it('Keep job values does not carry over to a different product on the same line', async () => {
    const query = { select: vi.fn(), in: vi.fn() };
    query.select.mockReturnValue(query);
    query.in.mockImplementation(async (_col: string, ids: string[]) => ({
      data: ids.map((id) => ({ id, epa_registration: '524-475', rei_hours: 24, phi_days: 30 })),
      error: null,
    }));
    mockLabelQueries(query);
    const view = render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep job values' }));

    view.rerender(<Notice rows={[{ ...row, product_id: 'product-2' }]} canEdit onApply={vi.fn()} />);
    expect(await screen.findByText('Atrazine 4L — REI: 12 hr → 24 hr')).toBeInTheDocument();
  });

  it('blank job value shows nothing', async () => {
    returnLabels(12);
    const view = render(<Notice rows={[{ ...row, phi_days: ' ' }]} canEdit onApply={vi.fn()} />);
    await waitFor(() => expect(mocks.from).toHaveBeenCalledWith('job_product_epa'));
    expect(view.container).toBeEmptyDOMElement();
  });

  it('shows Product when the job line has no product name', async () => {
    returnLabels(24);
    render(<Notice rows={[{ ...row, product_name: '' }]} canEdit onApply={vi.fn()} />);
    expect(await screen.findByText('Product — REI: 12 hr → 24 hr')).toBeInTheDocument();
  });

  it('refetches when product IDs change, not when a line value changes', async () => {
    const query = returnLabels(24);
    const onApply = vi.fn();
    const view = render(<Notice rows={[row]} canEdit onApply={onApply} />);
    await screen.findByRole('heading', { name: "Some lines differ from the product's current label" });

    view.rerender(<Notice rows={[{ ...row, rei_hours: '10' }]} canEdit onApply={onApply} />);
    expect(mocks.from).toHaveBeenCalledTimes(2);

    view.rerender(<Notice rows={[{ ...row, product_id: 'product-2' }]} canEdit onApply={onApply} />);
    await waitFor(() => expect(query.in).toHaveBeenCalledWith('id', ['product-2']));
    await waitFor(() => expect(mocks.from).toHaveBeenCalledTimes(4));
  });

  it('does not query or render when the job cannot be edited', () => {
    const view = render(<Notice rows={[row]} canEdit={false} onApply={vi.fn()} />);
    expect(view.container).toBeEmptyDOMElement();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('renders nothing when label values match', async () => {
    const query = returnLabels(12);
    const view = render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    await waitFor(() => expect(query.in).toHaveBeenCalledOnce());
    expect(view.container).toBeEmptyDOMElement();
  });

  it('shows a muted note and reports a lookup error', async () => {
    const error = { message: 'lookup failed' };
    returnLabels(24, error);
    render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    expect(await screen.findByText("Could not check this job's lines against the product label.")).toHaveClass('text-secondary');
    expect(mocks.captureException).toHaveBeenCalledWith(error, { extra: { context: 'job_label_corrections_lookup' } });
    expect(screen.queryByRole('heading', { name: "Some lines differ from the product's current label" })).not.toBeInTheDocument();
  });
});
