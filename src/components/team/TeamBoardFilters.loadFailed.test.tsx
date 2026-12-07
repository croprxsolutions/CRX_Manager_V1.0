import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TeamBoardFilters, { type FilterState } from './TeamBoardFilters';

type Result = { data: unknown[] | null; error: { message: string } | null } | Error;
const reads = vi.hoisted(() => ({ note_tags: [] as Result[], profile_public_view: [] as Result[] }));

vi.mock('../../lib/db', () => ({
  supabase: {
    from: (table: 'note_tags' | 'profile_public_view') => {
      const query: Record<string, unknown> = {};
      const answer = () => {
        const next = reads[table].shift() ?? { data: [], error: null };
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      };
      query.select = () => query;
      query.eq = () => query;
      query.neq = () => query;
      query.order = () => (table === 'note_tags' ? answer() : { then: (ok: (v: unknown) => void, bad: (e: unknown) => void) => answer().then(ok, bad) });
      return query;
    },
  },
}));

const filters: FilterState = { search: '', tags: [], assignees: [], priorities: [], showCompleted: false, overdueOnly: false };

function renderOpenFilters() {
  render(<TeamBoardFilters filters={filters} onChange={vi.fn()} onClear={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
}

describe('Team Board filters when their reads fail (#2715)', () => {
  beforeEach(() => {
    reads.note_tags = [];
    reads.profile_public_view = [];
  });

  it('says tags could not be loaded, not "No tags available", and Try again reloads them', async () => {
    reads.note_tags = [{ data: null, error: { message: 'offline' } }, { data: [{ id: 't1', name: 'Urgent', color: '#ff0000' }], error: null }];
    renderOpenFilters();
    expect(await screen.findByText(/Tags could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText('No tags available')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);
    expect(await screen.findByRole('button', { name: 'Urgent' })).toBeInTheDocument();
    expect(screen.queryByText(/Tags could not be loaded/)).toBeNull();
  });

  it('says team members could not be loaded when that read throws', async () => {
    reads.profile_public_view = [new Error('network down')];
    renderOpenFilters();
    expect(await screen.findByText(/Team members could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unassigned' })).toBeInTheDocument();
  });
});
