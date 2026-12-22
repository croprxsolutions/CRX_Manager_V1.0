import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn(), captureException: vi.fn(), readKeptLabels: vi.fn() }));
vi.mock('../../lib/jobEpa', () => ({ readKeptLabels: mocks.readKeptLabels }));
vi.mock('../../lib/db', () => ({ supabase: { from: mocks.from } }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: mocks.captureException } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

import JobLabelCorrectionsNotice from './JobLabelCorrectionsNotice';

const row = { product_id: 'product-1', product_name: 'Atrazine 4L', rei_hours: '12', phi_days: '30', quantity: '8' };
type Row = typeof row;

// Stands in for JobDetail, which holds the dismissal while the Chemicals tab mounts and unmounts.
function Notice({ mounted = true, jobId = null, ...props }: { rows: Row[]; canEdit: boolean; onApply: (next: Row[]) => void; mounted?: boolean; jobId?: string | null }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  return mounted ? <JobLabelCorrectionsNotice {...props} jobId={jobId} dismissedSignature={dismissed} onDismiss={setDismissed} /> : null;
}

function returnLabels(rei_hours: number, error: { message: string } | null = null) {
  const query = { select: vi.fn(), in: vi.fn() };
  query.select.mockReturnValue(query);
  query.in.mockResolvedValue({
    data: error ? null : [{ id: 'product-1', rei_hours, phi_days: 30 }],
    error,
  });
  mocks.from.mockReturnValue(query);
  return query;
}

describe('JobLabelCorrectionsNotice', () => {
  beforeEach(() => vi.clearAllMocks());

  it('#2952: a product the saved job already kept a label for is not offered the catalog correction', async () => {
    returnLabels(24);
    const other = { ...row, product_id: 'product-2', product_name: 'Other' };
    mocks.from.mockReturnValue((() => {
      const query = { select: vi.fn(), in: vi.fn() };
      query.select.mockReturnValue(query);
      query.in.mockResolvedValue({ data: [{ id: 'product-1', rei_hours: 24, phi_days: 30 }, { id: 'product-2', rei_hours: 48, phi_days: 30 }], error: null });
      return query;
    })());
    mocks.readKeptLabels.mockResolvedValue(new Map([['product-1', { rei_hours: 12 }]]));
    render(<Notice rows={[row, other]} canEdit onApply={vi.fn()} jobId="job-1" />);

    expect(await screen.findByText('Other — REI: 12 hr → 48 hr')).toBeInTheDocument();
    expect(screen.queryByText(/Atrazine 4L/)).not.toBeInTheDocument();
    expect(mocks.readKeptLabels).toHaveBeenCalledWith('job-1', expect.anything());
    expect(mocks.readKeptLabels.mock.calls[0][1]).toEqual(['product-1', 'product-2']);
  });

  it('#2952: a failed kept read says the check could not run (never offers the catalog value)', async () => {
    returnLabels(24);
    mocks.readKeptLabels.mockRejectedValue(new Error('boom'));
    render(<Notice rows={[row]} canEdit onApply={vi.fn()} jobId="job-1" />);

    expect(await screen.findByText("Could not check this job's lines against the product label.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update to current label' })).not.toBeInTheDocument();
  });

  it('#2952 Sol r1: a spray recorded after the notice loaded stops the catalog value at click time', async () => {
    returnLabels(24);
    mocks.readKeptLabels.mockResolvedValueOnce(new Map()).mockResolvedValueOnce(new Map([['product-1', { rei_hours: 12 }]]));
    const onApply = vi.fn();
    render(<Notice rows={[row]} canEdit onApply={onApply} jobId="job-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Update to current label' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('info', 'This job was already sprayed with these products, so it keeps the label it was sprayed under.'));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('#2952 Sol r1: a failed click-time check changes nothing', async () => {
    returnLabels(24);
    mocks.readKeptLabels.mockResolvedValueOnce(new Map()).mockRejectedValueOnce(new Error('boom'));
    const onApply = vi.fn();
    render(<Notice rows={[row]} canEdit onApply={onApply} jobId="job-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Update to current label' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', "Could not check this job's saved label values. Nothing was changed."));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('#2952 Sol r2: lines edited while the click-time check runs are never overwritten', async () => {
    returnLabels(24);
    let release!: (v: Map<string, unknown>) => void;
    mocks.readKeptLabels.mockResolvedValueOnce(new Map()).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const onApply = vi.fn();
    const { rerender } = render(<Notice rows={[row]} canEdit onApply={onApply} jobId="job-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Update to current label' }));
    expect(screen.getByRole('button', { name: 'Keep job values' })).toBeDisabled();
    rerender(<Notice rows={[{ ...row, quantity: '9' }]} canEdit onApply={onApply} jobId="job-1" />);
    release(new Map());
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('info', 'The job lines changed while the label check ran. Nothing was changed; review and try again.'));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('a new job (no id) never reads kept labels', async () => {
    returnLabels(24);
    render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    expect(await screen.findByText('Atrazine 4L — REI: 12 hr → 24 hr')).toBeInTheDocument();
    expect(mocks.readKeptLabels).not.toHaveBeenCalled();
  });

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
    expect(query.select).toHaveBeenCalledWith('id, rei_hours, phi_days');
    expect(query.in).toHaveBeenCalledWith('id', ['product-1']);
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
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it('Keep job values survives leaving and returning to the Chemicals tab', async () => {
    returnLabels(24);
    const view = render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep job values' }));

    view.rerender(<Notice rows={[row]} canEdit onApply={vi.fn()} mounted={false} />);
    view.rerender(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    await waitFor(() => expect(mocks.from).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('heading', { name: "Some lines differ from the product's current label" })).not.toBeInTheDocument();
  });

  it('Keep job values does not carry over to a different product on the same line', async () => {
    const query = { select: vi.fn(), in: vi.fn() };
    query.select.mockReturnValue(query);
    query.in.mockImplementation(async (_col: string, ids: string[]) => ({
      data: ids.map((id) => ({ id, rei_hours: 24, phi_days: 30 })),
      error: null,
    }));
    mocks.from.mockReturnValue(query);
    const view = render(<Notice rows={[row]} canEdit onApply={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep job values' }));

    view.rerender(<Notice rows={[{ ...row, product_id: 'product-2' }]} canEdit onApply={vi.fn()} />);
    expect(await screen.findByText('Atrazine 4L — REI: 12 hr → 24 hr')).toBeInTheDocument();
  });

  it('blank job value shows nothing', async () => {
    returnLabels(12);
    const view = render(<Notice rows={[{ ...row, phi_days: ' ' }]} canEdit onApply={vi.fn()} />);
    await waitFor(() => expect(mocks.from).toHaveBeenCalledOnce());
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
    expect(mocks.from).toHaveBeenCalledTimes(1);

    view.rerender(<Notice rows={[{ ...row, product_id: 'product-2' }]} canEdit onApply={onApply} />);
    await waitFor(() => expect(query.in).toHaveBeenCalledWith('id', ['product-2']));
    expect(mocks.from).toHaveBeenCalledTimes(2);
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
