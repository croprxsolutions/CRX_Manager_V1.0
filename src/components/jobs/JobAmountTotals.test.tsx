import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { readSprayedFigures } = vi.hoisted(() => ({ readSprayedFigures: vi.fn() }));
vi.mock('../../lib/db', () => ({ supabase: { from: vi.fn() } }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/sprayRecordFigures', async (orig) => ({ ...(await orig<typeof import('../../lib/sprayRecordFigures')>()), readSprayedFigures }));

import JobAmountTotals, { SprayedLineAmount } from './JobAmountTotals';
import { useSprayedAmounts } from './useSprayedAmounts';
import type { JobStockPathRead } from '../../lib/jobSourcedFrom';
import { calculateJobChemicalTotals, type JobChemicalPayloadSource } from '../../lib/jobChemicalPayload';

const LINE: JobChemicalPayloadSource = {
  product_id: 'p1', quantity: '18.75', unit: 'Gal', rate_per_acre: '32', rate_unit: 'fl oz', cost_per_unit_cents: '2745',
  price_per_unit_cents: '3210', diluent_rate: '', rei_hours: '', phi_days: '', warehouse: '', vendor: '', customer_supplied: false,
};
const figures = (planned: number | null, sprayed: number) =>
  ({ fieldAcres: new Map([['f1', sprayed]]), plannedAcres: planned, sprayedAcres: sprayed });

const AT_COMPLETION: JobStockPathRead = { available: true, path: 'at_completion' };

function Page({ finished = true, stockPath = AT_COMPLETION, viewer = 'admin', rows = [LINE], refreshKey = 0 }: {
  finished?: boolean; stockPath?: JobStockPathRead; viewer?: 'admin' | 'rep' | 'crew'; rows?: JobChemicalPayloadSource[]; refreshKey?: number;
}) {
  const amounts = useSprayedAmounts({ jobId: 'job-1', finished, office: viewer !== 'crew', stockPath, refreshKey });
  return (
    <>
      {rows.map((row, i) => <SprayedLineAmount key={i} amounts={amounts} quantity={row.quantity} unit={row.unit} />)}
      <JobAmountTotals amounts={amounts} rows={rows} planned={calculateJobChemicalTotals(rows)}
        isAdmin={viewer === 'admin'} isCrew={viewer === 'crew'} costCalculatedOnSave={false} />
    </>
  );
}
const text = () => document.body.textContent ?? '';

beforeEach(() => { vi.clearAllMocks(); readSprayedFigures.mockResolvedValue(figures(75, 60)); });

describe('a finished job sprayed on fewer acres than planned', () => {
  it('MONEY: shows what was sprayed and names the old totals as the plan', async () => {
    render(<Page />);
    expect(await screen.findByText('Sprayed Total Cost: $411.75')).toBeInTheDocument();
    expect(screen.getByText('Sprayed Total Price: $481.50')).toBeInTheDocument();
    expect(screen.getByText('Sprayed: 15 Gal')).toBeInTheDocument();
    expect(screen.getByText("Sprayed 60 of 75 planned acres. The sprayed totals use this job's saved prices, so its invoice can differ.")).toBeInTheDocument();
    expect(screen.getByText('Planned Total Cost: $514.69')).toBeInTheDocument();
    expect(screen.getByText('Planned Total Price: $601.88')).toBeInTheDocument();
  });

  it('shows a rep no cost, and crew no cost or price', async () => {
    const rep = render(<Page viewer="rep" />);
    await screen.findByText('Sprayed Total Price: $481.50');
    expect(text()).not.toMatch(/cost/i);
    rep.unmount();
    render(<Page viewer="crew" />);
    await screen.findByText('Sprayed: 15 Gal');
    expect(text()).not.toMatch(/\$|cost|price/i);
  });

  it('MONEY: a customer-supplied line shows its sprayed amount and stays at $0', async () => {
    render(<Page rows={[{ ...LINE, customer_supplied: true }]} />);
    expect(await screen.findByText('Sprayed Total Price: $0.00')).toBeInTheDocument();
    expect(screen.getByText('Sprayed: 15 Gal')).toBeInTheDocument();
  });

  it('reads again when the job is read again', async () => {
    const view = render(<Page />);
    await screen.findByText('Sprayed: 15 Gal');
    readSprayedFigures.mockResolvedValue(figures(75, 30));
    view.rerender(<Page refreshKey={1} />);
    expect(screen.getByText(/Reading what was sprayed/)).toBeInTheDocument();
    expect(screen.queryByText('Sprayed: 15 Gal')).toBeNull();
    expect(await screen.findByText('Sprayed: 7.5 Gal')).toBeInTheDocument();
  });
});

describe('when there is nothing different to show', () => {
  it.each([['sprayed as planned', figures(75, 75)], ['sprayed as planned, on acres added up', figures(0.3, 0.1 + 0.2)], ['an older job with no filed acres', null], ['a record that kept no planned acres', figures(null, 60)]])('%s keeps the page as it was', async (_name, read) => {
    readSprayedFigures.mockResolvedValue(read);
    render(<Page />);
    expect(await screen.findByText('Total Price: $601.88')).toBeInTheDocument();
    expect(screen.getByText('Total Cost: $514.69')).toBeInTheDocument();
    expect(text()).not.toMatch(/sprayed|planned/i);
  });

  it('a job that is not finished reads nothing', () => {
    render(<Page finished={false} />);
    expect(screen.getByText('Total Price: $601.88')).toBeInTheDocument();
    expect(readSprayedFigures).not.toHaveBeenCalled();
  });
});

describe('when the sprayed amount is not known', () => {
  it('MONEY: says a failed read shows the plan, and guesses nothing', async () => {
    readSprayedFigures.mockRejectedValue(new Error('offline'));
    render(<Page />);
    expect(screen.getByText(/Reading what was sprayed/)).toBeInTheDocument();
    expect(await screen.findByText('What was sprayed could not be read, so these are the planned amounts.')).toBeInTheDocument();
    expect(screen.getByText('Planned Total Price: $601.88')).toBeInTheDocument();
    expect(text()).not.toMatch(/Sprayed:|Sprayed Total/);
  });

  it('names a finished field-work job\'s totals as the plan, and does not scale them', async () => {
    render(<Page stockPath={{ available: true, path: 'batch' }} />);
    await waitFor(() => expect(screen.getByText('These are the planned amounts, not what was sprayed.')).toBeInTheDocument());
    expect(screen.getByText('Planned Total Price: $601.88')).toBeInTheDocument();
    expect(text()).not.toMatch(/Sprayed:|Sprayed Total/);
    expect(readSprayedFigures).not.toHaveBeenCalled();
  });

  it('says the figures are the plan when the kind of job could not be read either', async () => {
    readSprayedFigures.mockResolvedValue(null);
    const view = render(<Page stockPath={{ available: false, path: null, loading: true }} />);
    await waitFor(() => expect(readSprayedFigures).toHaveBeenCalled());
    expect(screen.getByText(/Reading what was sprayed/)).toBeInTheDocument();
    view.rerender(<Page stockPath={{ available: false, path: null }} />);
    expect(await screen.findByText(/What was sprayed could not be read/)).toBeInTheDocument();
    expect(screen.getByText('Planned Total Price: $601.88')).toBeInTheDocument();
  });
});
