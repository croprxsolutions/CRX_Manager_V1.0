/** Jobs: refreshing the list after a crew change keeps the Ground Crews window and its drafts (#3859). */
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';

const H = vi.hoisted(() => ({
  jobReads: 0,
  saved: null as null | ((reply: unknown) => void),
  crews: [{ id: 'crew-1', name: 'North Crew', is_active: true }],
}));

vi.mock('../lib/db', async () => ({
  ...(await vi.importActual<typeof import('../lib/db')>('../lib/db')),
  supabase: {
    from: (table: string) => {
      if (table === 'jobs') H.jobReads += 1;
      const query = buildInMemoryQuery(table === 'ground_crews' ? H.crews : []) as object;
      return Object.assign(query, {
        insert: () => ({ select: () => new Promise((resolve) => { H.saved = resolve; }) }),
      });
    },
    rpc: () => buildInMemoryQuery([]),
  },
}));
vi.mock('../contexts/AuthContext', () => {
  const auth = { role: 'admin', profile: { id: 'user-1', role: 'admin' }, isSignedInAs: () => true };
  return { useAuth: () => auth };
});
vi.mock('../components/ui/Toast', () => {
  const value = { toast: vi.fn() };
  return { useToast: () => value };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import Jobs from './Jobs';

it('keeps the next crew name and an unsaved rename while the jobs list refreshes', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Crews' }));
  const rename = await screen.findByLabelText('Crew name for North Crew');
  const box = screen.getByLabelText('New crew name');
  fireEvent.change(rename, { target: { value: 'North Tea' } });
  fireEvent.change(box, { target: { value: 'South Crew' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  fireEvent.change(box, { target: { value: 'East Crew' } });
  const readsBefore = H.jobReads;
  H.crews.push({ id: 'crew-2', name: 'South Crew', is_active: true });
  await act(async () => H.saved!({ data: [{ id: 'crew-2' }], error: null }));
  expect(await screen.findByLabelText('Crew name for South Crew')).toBeInTheDocument();
  expect(H.jobReads).toBeGreaterThan(readsBefore); // the list behind still refreshed
  expect(screen.getByLabelText('New crew name')).toHaveValue('East Crew');
  expect(screen.getByLabelText('Crew name for North Crew')).toHaveValue('North Tea');
});
