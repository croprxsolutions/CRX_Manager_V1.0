import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import ProgramTracker from './ProgramTracker';

const { rpc, toast } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }));
vi.mock('../lib/db', () => ({ supabase: { rpc }, assertRpcResult: (data: unknown) => data }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../utils/season', () => ({ computeSeason: () => 2027 }));

const rows = [
  {
    customer_id: 'farm-1', customer_name: 'Alder Farm', quote_id: 'quote-1',
    quote_number: 'Q-1', section_id: 'section-1', program_name: 'Alder Program',
    needed_by_date: null, planned_acres: 100, completed_acres: 100, completion_pct: 100,
    status: 'completed', job_count: 1, blend_ticket_count: 1, invoiced_amount_cents: 123456,
  },
  {
    customer_id: 'farm-2', customer_name: 'Pine Farm', quote_id: 'quote-2',
    quote_number: 'Q-2', section_id: 'section-2', program_name: 'Pine Program',
    needed_by_date: null, planned_acres: 40, completed_acres: 0, completion_pct: 0,
    status: 'not_started', job_count: 0, blend_ticket_count: 0, invoiced_amount_cents: 0,
  },
];

function LocationSearch() {
  return <output aria-label="Location">{useLocation().search}</output>;
}

function openTracker(search = '') {
  render(
    <MemoryRouter initialEntries={['/program-tracker' + search]}>
      <ProgramTracker />
      <LocationSearch />
    </MemoryRouter>,
  );
}

describe('Program Tracker handoffs', () => {
  beforeEach(() => rpc.mockReset().mockResolvedValue({ data: rows, error: null }));
  afterEach(cleanup);

  it('uses shared URL filters and links to the exact planned quote', async () => {
    openTracker('?season=2026&customer=farm-1&status=completed');
    expect(await screen.findByRole('link', { name: 'Alder Program' })).toHaveAttribute('href', '/quotes/quote-1');
    expect(screen.queryByRole('link', { name: 'Pine Program' })).not.toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith('get_payer_program_completion', { p_season: 2026 });

    const details = screen.getByRole('button', { name: 'Details for Alder Program, Alder Farm' });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Quote Q-1')).toBeInTheDocument();
    expect(screen.getByText('Invoiced $1,234.56')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Season' }), { target: { value: '2027' } });
    expect(screen.getByLabelText('Location')).toHaveTextContent('?season=2027&status=completed');
    expect(await screen.findByRole('link', { name: 'Alder Program' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Customer' })).toHaveValue('');
  });

  it('ignores an unsupported season and an inherited property used as a status', async () => {
    openTracker('?season=1999&status=constructor');
    expect(await screen.findByRole('link', { name: 'Alder Program' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pine Program' })).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith('get_payer_program_completion', { p_season: 2027 });
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('');
  });

  it('shows unavailable summary values when loading fails', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error('Report unavailable') });
    openTracker();
    await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getAllByText('—')).toHaveLength(4);
  });

  it('offers a way out when filters hide every result', async () => {
    openTracker('?customer=farm-1&status=not_started');
    await screen.findByText('No programs match these filters');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'Alder Program' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pine Program' })).toBeInTheDocument();
  });
});
