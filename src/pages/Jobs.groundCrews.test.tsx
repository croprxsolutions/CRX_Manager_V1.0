/** Jobs: refreshing the list after a change keeps the Crews, Tags and Batches windows and their drafts (#3859, #4390). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';

const H = vi.hoisted(() => ({
  jobReads: 0,
  saved: null as null | ((reply: unknown) => void),
  crews: [] as Array<Record<string, unknown>>,
  jobs: [] as Array<Record<string, unknown>>,
  holdCrews: null as null | Array<(error?: { message: string }) => void>,
}));

vi.mock('../lib/db', async () => ({
  ...(await vi.importActual<typeof import('../lib/db')>('../lib/db')),
  supabase: {
    from: (table: string) => {
      if (table === 'jobs') H.jobReads += 1;
      const rows = table === 'ground_crews' ? [...H.crews] : table === 'jobs' ? H.jobs : [];
      const query = buildInMemoryQuery(rows);
      const held = table === 'ground_crews' ? H.holdCrews : null;
      if (held) {
        query.then = (resolve: (reply: unknown) => void) => { held.push((error) => resolve(error ? { data: null, error } : { data: rows, error: null })); };
      }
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

const job = (n: number, date: string) => ({ id: `job-${n}`, job_number: `JOB-${n}`, status: 'scheduled', job_date: date, total_acres: 40,
  remaining_acres: 40, customer: { farm_name: 'Test Farm' }, job_fields: [], job_chemicals: [], job_tag_assignments: [], job_location_dispatches: [] });

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  H.crews = [{ id: 'crew-1', name: 'North Crew', is_active: true }];
  H.jobs = [];
  H.holdCrews = null;
  H.saved = null;
});
afterEach(cleanup);

it('refreshes with the filters applied since, when a crew save finishes after a new search', async () => {
  H.jobs = [job(1, '2026-07-01'), job(2, '2026-08-01')];
  render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Crews' }));
  const box = await screen.findByLabelText('New crew name');
  fireEvent.change(box, { target: { value: 'South Crew' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.change(screen.getByLabelText('Schedule date from'), { target: { value: '2026-07-15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search *' }));
  expect((await screen.findAllByText('JOB-2')).length).toBeGreaterThan(0);
  expect(screen.queryAllByText('JOB-1')).toHaveLength(0);
  const readsBefore = H.jobReads;
  await act(async () => H.saved!({ data: [{ id: 'crew-2' }], error: null }));
  await waitFor(() => expect(H.jobReads).toBeGreaterThan(readsBefore));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(screen.getAllByText('JOB-2').length).toBeGreaterThan(0);
  expect(screen.queryAllByText('JOB-1')).toHaveLength(0);
});

it.each([
  ['an older load finishes last', [1, 0], null, 'East Crew'],
  ['the newer load fails first', [1, 0], 1, 'South Crew'],
  ['the newer load fails last', [0, 1], 1, 'South Crew'],
])('keeps the newest crew list that loaded when %s', async (_label, order, failing, shown) => {
  render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Crews' }));
  const box = await screen.findByLabelText('New crew name');
  const held: NonNullable<typeof H.holdCrews> = [];
  H.holdCrews = held;
  for (const name of ['South Crew', 'East Crew']) {
    fireEvent.change(box, { target: { value: name } });
    fireEvent.keyDown(box, { key: 'Enter' });
    H.crews.push({ id: name, name, is_active: true });
    await act(async () => H.saved!({ data: [{ id: name }], error: null }));
  }
  expect(held).toHaveLength(2);
  for (const load of order) {
    await act(async () => held[load](load === failing ? { message: 'offline' } : undefined));
  }
  expect(screen.getByLabelText(`Crew name for ${shown}`)).toBeInTheDocument();
});

it('keeps the next crew name and an unsaved rename while the jobs list refreshes', async () => {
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

it.each([
  { open: /Tags/, box: 'New tag name' },
  { open: /Batches/, box: 'New batch name' },
])('keeps the $box typed while the jobs list refreshes after a save', async ({ open, box: label }) => {
  render(<MemoryRouter initialEntries={['/jobs']}><Jobs /></MemoryRouter>);
  fireEvent.click((await screen.findAllByRole('button', { name: open }))[0]);
  const box = await screen.findByLabelText(label);
  fireEvent.change(box, { target: { value: 'First' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(H.saved).not.toBeNull());
  fireEvent.change(box, { target: { value: 'Second' } });
  const readsBefore = H.jobReads;
  await act(async () => H.saved!({ data: [{ id: 'new-1' }], error: null }));
  await waitFor(() => expect(H.jobReads).toBeGreaterThan(readsBefore));
  expect(screen.getByLabelText(label)).toHaveValue('Second');
});
