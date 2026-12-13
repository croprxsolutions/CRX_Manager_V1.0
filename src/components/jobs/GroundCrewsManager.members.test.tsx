/** Ground crews: a slower member load for a crew opened earlier never fills another crew's list (#3718). */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import GroundCrewsManager from './GroundCrewsManager';
import type { GroundCrew } from '../../types';

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'admin-1', role: 'admin' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const h = vi.hoisted(() => ({
  pending: new Map<string, (rows: unknown[]) => void>(),
}));

vi.mock('../../lib/db', () => ({
  checkMutationResult: vi.fn(),
  supabase: {
    from: () => {
      let crewId = '';
      const chain = {
        select: () => chain,
        eq: (_col: string, v: string) => { crewId = v; return chain; },
        order: () => new Promise((resolve) => h.pending.set(crewId, (rows) => resolve({ data: rows, error: null }))),
      };
      return chain;
    },
  },
}));

const crews = [
  { id: 'crew-a', name: 'Crew A', is_active: true },
  { id: 'crew-b', name: 'Crew B', is_active: true },
] as unknown as GroundCrew[];

describe('GroundCrewsManager members', () => {
  it('keeps the newer crew\'s members when an older, slower load finishes last (#3718)', async () => {
    render(<GroundCrewsManager open onClose={vi.fn()} crews={crews} onChanged={vi.fn()} />);
    const [membersA, membersB] = screen.getAllByRole('button', { name: /Members/ });
    fireEvent.click(membersA);
    fireEvent.click(membersB);
    h.pending.get('crew-b')!([{ id: 'm-b', crew_id: 'crew-b', name: 'Bea Crew B', is_active: true }]);
    expect(await screen.findByText('Bea Crew B')).toBeInTheDocument();
    // Crew A's older answer arrives last: it must not replace Crew B's members.
    h.pending.get('crew-a')!([{ id: 'm-a', crew_id: 'crew-a', name: 'Al Crew A', is_active: true }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Al Crew A')).not.toBeInTheDocument();
    expect(screen.getByText('Bea Crew B')).toBeInTheDocument();
  });
});
