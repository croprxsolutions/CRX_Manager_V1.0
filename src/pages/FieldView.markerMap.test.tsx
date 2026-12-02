import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localToday } from '../lib/dateUtils';
import FieldView from './FieldView';

const fixtures = vi.hoisted(() => ({
  mapReads: vi.fn(), jobReads: vi.fn(), toast: vi.fn(),
  queued: new Set<string>(),
  jobGate: null as Promise<void> | null,
  legacyGate: null as Promise<void> | null,
  locationGate: null as Promise<void> | null,
  geometryGate: null as Promise<void> | null,
  geometryError: null as { message: string } | null,
  locationsError: null as { message: string } | null,
  dispatchError: null as { message: string; code?: string } | null,
  wholeJobStatus: 'scheduled',
  splitJobStatus: 'scheduled',
  wholeJobDate: null as string | null,
  splitJobDate: null as string | null,
  omitGeometry: false,
  omitLocation: false,
  unlinkedLocation: false,
  sharedField: false,
  movedField: false,
  movedWholeField: false,
}));

const jobFields = [
  { id: 'whole-location', job_id: 'whole-job', field_id: 'whole-field' },
  { id: 'my-location', job_id: 'split-job', field_id: 'my-field' },
  { id: 'other-location', job_id: 'split-job', field_id: 'other-field' },
];

const geometry = [
  { id: 'whole-field', field_name: 'Whole-job field' },
  { id: 'my-field', field_name: 'My dispatched field' },
  { id: 'other-field', field_name: 'Other crew field' },
];

function reply(rows: readonly unknown[], error: { message: string } | null = null, gate = fixtures.jobGate) {
  const result = (gate ?? Promise.resolve()).then(() => ({ data: error ? null : rows, error, count: rows.length }));
  return {
    eq: () => reply(rows, error, gate),
    is: () => reply(rows, error, gate),
    or: () => reply(rows, error, gate),
    maybeSingle: () => reply([], null, gate),
    order: () => reply(rows, error, gate),
    range: () => reply(rows, error, gate),
    abortSignal: () => reply(rows, error, gate),
    then: result.then.bind(result),
  };
}

vi.mock('../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/db')>(),
  supabase: {
    from: (table: string) => ({
      select: () => table === 'job_chemicals_crew' ? reply([]) : table === 'jobs_crew' ? reply([{
        id: 'whole-job', job_number: 'J-100', status: fixtures.wholeJobStatus, job_date: fixtures.wholeJobDate, customer: { farm_name: 'Whole job farm' },
      }], null, fixtures.legacyGate) : {
        in: (column: 'id' | 'job_id', ids: string[]) => {
          fixtures.mapReads(column, ids);
          const rows = jobFields.filter((row) => ids.includes(row[column]) && !(fixtures.omitLocation && row.id === 'my-location'));
          return reply(rows.map((row) => {
            if (fixtures.unlinkedLocation && row.id === 'my-location') return { ...row, field_id: null };
            if (row.id !== 'whole-location') return row;
            if (fixtures.movedWholeField) return { ...row, field_id: 'other-field' };
            return fixtures.sharedField ? { ...row, field_id: 'my-field' } : row;
          }), fixtures.locationsError, fixtures.locationGate);
        },
      },
    }),
    rpc: (name: string, args?: { p_field_ids: string[] }) => {
      if (name !== 'get_dispatched_list') {
        const rows = geometry.filter((row) => args?.p_field_ids.includes(row.id) && !(fixtures.omitGeometry && row.id === 'my-field'));
        return reply(rows, fixtures.geometryError, fixtures.geometryGate);
      }
      fixtures.jobReads();
      return reply([{
        dispatch_id: 'dispatch', job_field_id: fixtures.movedField ? 'other-location' : 'my-location', job_id: 'split-job', job_number: 'J-101',
        job_status: fixtures.splitJobStatus, job_date: fixtures.splitJobDate, field_id: fixtures.movedField ? 'other-field' : 'my-field',
        dispatch_status: 'dispatched', assignee_kind: 'applicator',
        applicator_id: 'user-1', field_name: 'My dispatched field', customer_name: 'Split job farm',
      }], fixtures.dispatchError);
    },
  },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'applicator', full_name: 'Applicator' }, role: 'applicator', deniedPages: [] }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: fixtures.toast }) }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: vi.fn() }));
vi.mock('../hooks/useQueuedJobCompletions', () => ({ useQueuedJobCompletions: () => ({ queuedJobIds: fixtures.queued, markQueued: vi.fn() }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/map/CrewFieldMarkerMap', () => ({
  default: ({ fields, placementAllowed, refreshKey, onFieldClick }: {
    fields: typeof geometry; placementAllowed: boolean; refreshKey: number; onFieldClick: (id: string) => void;
  }) => (
    <section aria-label="Marker fields" data-refresh-key={refreshKey}>
      {fields.map((field) => <h3 key={field.id}><button onClick={() => onFieldClick(field.id)}>{field.field_name}</button></h3>)}
      <input aria-label="Draft marker note" />
      <button disabled={!placementAllowed}>Add marker</button>
    </section>
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
beforeEach(() => {
  vi.clearAllMocks();
  fixtures.queued = new Set();
  fixtures.jobGate = null;
  fixtures.legacyGate = null;
  fixtures.locationGate = null;
  fixtures.geometryGate = null;
  fixtures.geometryError = null;
  fixtures.locationsError = null;
  fixtures.dispatchError = null;
  fixtures.wholeJobStatus = 'scheduled';
  fixtures.splitJobStatus = 'scheduled';
  fixtures.wholeJobDate = null;
  fixtures.splitJobDate = null;
  fixtures.omitGeometry = false;
  fixtures.omitLocation = false;
  fixtures.unlinkedLocation = false;
  fixtures.sharedField = false;
  fixtures.movedField = false;
  fixtures.movedWholeField = false;
});

const fieldView = () => <MemoryRouter><FieldView /></MemoryRouter>;

async function openMap() {
  await screen.findByText('J-100');
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await waitFor(() => expect(screen.queryByText('Checking assigned fields…')).not.toBeInTheDocument());
  return within(screen.getByRole('region', { name: 'Marker fields' }));
}

it('rechecks dispatch on first Map open and keeps the same map mounted while fields refresh', async () => {
  render(fieldView());
  await screen.findByText('J-100');
  fixtures.movedField = true;
  let finish = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finish = resolve; });
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));

  const region = screen.getByRole('region', { name: 'Marker fields' });
  const map = within(region);
  expect(fixtures.jobReads).toHaveBeenCalledTimes(2);
  expect(await map.findByRole('heading', { name: 'Whole-job field' })).toBeVisible();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
  await act(async () => finish());
  expect(map.getByRole('heading', { name: 'Other crew field' })).toBeVisible();
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).not.toBeInTheDocument();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();
  expect(screen.getByRole('region', { name: 'Marker fields' })).toBe(region);
  expect(fixtures.jobReads).toHaveBeenCalledTimes(2);
});

it('loads the first map when the original list read is still pending', async () => {
  let finishList = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finishList = resolve; });
  render(fieldView());
  fixtures.jobGate = null;
  fixtures.movedField = true;
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));

  const map = within(screen.getByRole('region', { name: 'Marker fields' }));
  expect(await map.findByRole('heading', { name: 'Other crew field' })).toBeVisible();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();
  await act(async () => finishList());
  expect(map.getByRole('heading', { name: 'Other crew field' })).toBeVisible();
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).not.toBeInTheDocument();
});

it.each(['mount', 'reload', 'sent completion'] as const)('waits for slow My Day reads after %s', async (source) => {
  localStorage.clear();
  if (source === 'sent completion') fixtures.queued = new Set(['whole-job']);
  const view = source === 'mount' ? undefined : render(fieldView());
  if (view) await screen.findByText('J-100');

  vi.useFakeTimers();
  let finish = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finish = resolve; });
  if (source === 'mount') render(fieldView());
  if (source === 'reload') fireEvent.click(screen.getByRole('button', { name: 'Reload my jobs' }));
  if (source === 'sent completion') {
    fixtures.queued = new Set();
    view?.rerender(fieldView());
  }
  await act(async () => vi.advanceTimersByTimeAsync(16_000));
  expect(screen.queryByText("Couldn't load your jobs")).not.toBeInTheDocument();
  expect(screen.queryByText(/saved copy/i)).not.toBeInTheDocument();
  expect(screen.queryByText('J-100')).not.toBeInTheDocument();

  fixtures.jobGate = null;
  await act(async () => finish());
  expect(screen.getByText('J-100')).toBeVisible();
});

it('lets the map retry after a timeout during initial list load without showing an empty My Day', async () => {
  localStorage.clear();
  vi.useFakeTimers();
  let finishList = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finishList = resolve; });
  render(fieldView());
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  fixtures.jobGate = new Promise<void>(() => {});
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));

  await act(async () => vi.advanceTimersByTimeAsync(14_999));
  expect(screen.getByText('Checking assigned fields…')).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('button', { name: 'Reload map' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(screen.getByText("Couldn't load your jobs")).toBeVisible();
  expect(screen.queryByText(/No jobs assigned to you right now/)).not.toBeInTheDocument();

  fixtures.jobGate = null;
  fixtures.movedField = true;
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Map' })));
  await act(async () => finishList());
  expect(screen.getByRole('heading', { name: 'Other crew field' })).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'My dispatched field' })).not.toBeInTheDocument();
});

it.each([
  { status: 'completed', search: '', job: 'J-100' },
  { status: 'cancelled', search: '', job: 'J-100' },
  { status: 'invoiced', search: '', job: 'J-100' },
  { status: 'completed', search: 'farm', job: 'J-100' },
  { status: 'completed', search: ' split JOB ', job: 'J-101' },
  { status: 'scheduled', search: ' whole JOB ', job: 'J-100' },
  { status: 'scheduled', search: '', job: 'J-100' },
  { status: 'scheduled', search: 'no matching job', job: 'J-100' },
])('opens $job on a shared field tap with $status and search "$search"', async ({ status, search, job }) => {
  fixtures.sharedField = true;
  fixtures.splitJobStatus = status;
  render(fieldView());
  await screen.findByText('J-100');
  fireEvent.change(screen.getByRole('textbox', { name: 'Search job number or customer' }), { target: { value: search } });
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await waitFor(() => expect(screen.queryByText('Checking assigned fields…')).not.toBeInTheDocument());
  const field = await screen.findByRole('button', { name: 'My dispatched field' });
  await act(async () => fireEvent.click(field));
  expect(screen.getByRole('button', { name: new RegExp(job) })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('textbox', { name: 'Search job number or customer' })).toHaveValue(search === 'no matching job' ? '' : search);
});

it.each([
  { wholeDate: '2000-01-01', splitDate: localToday(), job: 'J-101' },
  { wholeDate: '2000-01-01', splitDate: '2000-01-02', job: 'J-100' },
])('opens the first active job in display order ($job) for a shared field', async ({ wholeDate, splitDate, job }) => {
  fixtures.sharedField = true;
  fixtures.wholeJobDate = wholeDate;
  fixtures.splitJobDate = splitDate;
  render(fieldView());
  const map = await openMap();
  await act(async () => fireEvent.click(map.getByRole('button', { name: 'My dispatched field' })));
  expect(screen.getByRole('button', { name: new RegExp(job) })).toHaveAttribute('aria-expanded', 'true');
});

it.each(['jobGate', 'legacyGate', 'locationGate', 'geometryGate'] as const)('warns at the read deadline and ignores the late %s reply after Retry', async (gate) => {
  render(fieldView());
  const map = await openMap();
  expect(map.getByRole('heading', { name: 'My dispatched field' })).toBeVisible();
  vi.useFakeTimers();
  let finish = () => {};
  fixtures[gate] = new Promise<void>((resolve) => { finish = resolve; });
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await act(async () => {});
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();

  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByText(/Couldn't check all assigned fields/)).toBeVisible();
  const retry = screen.getByRole('button', { name: 'Reload map' });
  expect(retry).toBeEnabled();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();

  fixtures[gate] = null;
  fixtures.movedField = true;
  await act(async () => fireEvent.click(retry));
  expect(map.getByRole('heading', { name: 'Other crew field' })).toBeVisible();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();
  await act(async () => finish());
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).not.toBeInTheDocument();
  expect(map.getByRole('heading', { name: 'Other crew field' })).toBeVisible();
});

it('includes whole-job fields and only the dispatched locations on a split job', async () => {
  render(fieldView());
  const map = await openMap();
  expect(await map.findByRole('heading', { name: 'Whole-job field' })).toBeInTheDocument();
  expect(map.getByRole('heading', { name: 'My dispatched field' })).toBeInTheDocument();
  expect(map.queryByRole('heading', { name: 'Other crew field' })).toBeNull();
  const reads = [['id', ['my-location']], ['job_id', ['whole-job']]];
  expect(fixtures.mapReads.mock.calls).toEqual([...reads, ...reads]);
});

it('keeps a shared field on the map when its first job is filtered out', async () => {
  fixtures.sharedField = true;
  render(fieldView());
  await screen.findByText('J-100');
  fireEvent.change(screen.getByRole('textbox', { name: 'Search job number or customer' }), { target: { value: 'J-100' } });
  const map = await openMap();
  expect(await map.findByRole('heading', { name: 'My dispatched field' })).toBeInTheDocument();
});

it('warns when the map fields fail to load and retries the field check', async () => {
  fixtures.geometryError = { message: 'Failed to fetch' };
  render(fieldView());
  const map = await openMap();
  expect(await screen.findByText(/Couldn't check all assigned fields/)).toBeInTheDocument();
  expect(map.queryByRole('heading', { name: 'Whole-job field' })).toBeNull();
  fixtures.geometryError = null;
  let finish = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finish = resolve; });
  fireEvent.click(screen.getByRole('button', { name: 'Reload map' }));
  expect(screen.getByRole('button', { name: 'Checking assigned fields…' })).toBeDisabled();
  fixtures.jobGate = null;
  await act(async () => finish());
  expect(await map.findByRole('heading', { name: 'Whole-job field' })).toBeInTheDocument();
  expect(screen.queryByText(/Couldn't check all assigned fields/)).toBeNull();
});

it('keeps a checking map read-only and removes a whole-job field when the new assignment returns', async () => {
  render(fieldView());
  const map = await openMap();
  expect(await map.findByRole('heading', { name: 'Whole-job field' })).toBeInTheDocument();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();

  let finish = () => {};
  fixtures.locationGate = new Promise<void>((resolve) => { finish = resolve; });
  fixtures.movedWholeField = true;
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload my jobs' }));
  await waitFor(() => expect(fixtures.mapReads).toHaveBeenCalledTimes(5));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  expect(screen.getByText('Checking assigned fields…')).toBeInTheDocument();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();

  await act(async () => finish());
  expect(map.getByRole('heading', { name: 'Other crew field' })).toBeInTheDocument();
  expect(map.queryByRole('heading', { name: 'Whole-job field' })).toBeNull();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();
});

it.each(['geometry', 'locations'] as const)('hides a field after fresh dispatch moves the job when %s lookup fails', async (failed) => {
  render(fieldView());
  const map = await openMap();
  expect(await map.findByRole('heading', { name: 'My dispatched field' })).toBeInTheDocument();

  fixtures.movedField = true;
  if (failed === 'geometry') fixtures.geometryError = { message: 'Failed to fetch' };
  else fixtures.locationsError = { message: 'Failed to fetch' };
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload my jobs' }));
  await waitFor(() => expect(fixtures.mapReads).toHaveBeenCalledWith('id', ['other-location']));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  expect(await screen.findByText(/Couldn't check all assigned fields/)).toBeInTheDocument();
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).not.toBeInTheDocument();
  if (failed === 'geometry') expect(map.getByRole('heading', { name: 'Whole-job field' })).toBeInTheDocument();
  else expect(map.queryByRole('heading', { name: 'Whole-job field' })).not.toBeInTheDocument();
});

it.each(['omitLocation', 'omitGeometry', 'unlinkedLocation'] as const)('labels a partial response while preserving fields that loaded (%s)', async (missing) => {
  fixtures[missing] = true;
  render(fieldView());
  const map = await openMap();
  expect(await map.findByRole('heading', { name: 'Whole-job field' })).toBeInTheDocument();
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).toBeNull();
  expect(screen.getByText(/Couldn't check all assigned fields/)).toBeInTheDocument();
});

it('keeps the map usable for rechecking and retains the draft during a slow list refresh after send', async () => {
  fixtures.queued = new Set(['whole-job']);
  const view = render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'Whole-job field' });
  const note = map.getByRole('textbox', { name: 'Draft marker note' });
  fireEvent.change(note, { target: { value: 'Keep this draft' } });
  vi.useFakeTimers();
  let finish = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finish = resolve; });
  fixtures.queued = new Set();
  view.rerender(fieldView());
  await act(async () => vi.advanceTimersByTimeAsync(16_000));
  expect(fixtures.jobReads).toHaveBeenCalledTimes(3);
  expect(screen.getByRole('button', { name: 'Reload map' })).toBeEnabled();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
  expect(note).toBeInTheDocument();
  expect(note).toHaveValue('Keep this draft');
  fixtures.jobGate = null;
  await act(async () => finish());
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();
  expect(map.getByRole('textbox', { name: 'Draft marker note' })).toHaveValue('Keep this draft');
});

it('keeps the marker draft when going to the job list and back', async () => {
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'Whole-job field' });
  const note = map.getByRole('textbox', { name: 'Draft marker note' });
  fireEvent.change(note, { target: { value: 'Keep this draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(note).not.toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search job number or customer' }), { target: { value: 'nothing matches' } });
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  expect(map.getByRole('textbox', { name: 'Draft marker note' })).toHaveValue('Keep this draft');
  expect(map.getByRole('heading', { name: 'Whole-job field' })).toBeVisible();
});

it('rechecks assignments and marker access on returning from the job list', async () => {
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'My dispatched field' });
  const mapRegion = screen.getByRole('region', { name: 'Marker fields' });
  expect(mapRegion).toHaveAttribute('data-refresh-key', '1');

  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fixtures.movedField = true;
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  expect(mapRegion).toHaveAttribute('data-refresh-key', '2');
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
  expect(await map.findByRole('heading', { name: 'Other crew field' })).toBeInTheDocument();
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).toBeNull();
});

it('rechecks dispatch when the phone resumes with the map still open', async () => {
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'My dispatched field' });
  fixtures.movedField = true;
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    fireEvent(document, new Event('visibilitychange'));
    expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
    expect(await map.findByRole('heading', { name: 'Other crew field' })).toBeInTheDocument();
    expect(map.queryByRole('heading', { name: 'My dispatched field' })).toBeNull();
  } finally {
    visibility.mockRestore();
  }
});

it.each([false, true])('keeps offline job completion available after a map recheck (navigator online: %s)', async (online) => {
  fixtures.wholeJobStatus = 'in_progress';
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'Whole-job field' });
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(screen.getByRole('button', { name: 'Complete Job' })).toBeEnabled();

  const onlineState = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  try {
    if (!online) act(() => { window.dispatchEvent(new Event('offline')); });
    fixtures.dispatchError = { message: 'Failed to fetch' };
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    if (online) await screen.findByText(/Couldn't check all assigned fields/);
    expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(await screen.findByRole('button', { name: 'Complete Job' })).toBeEnabled();
  } finally {
    onlineState.mockRestore();
  }
});

it('keeps the loaded job list when a map recheck hits a temporary server error', async () => {
  fixtures.wholeJobStatus = 'in_progress';
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'Whole-job field' });
  fixtures.dispatchError = { message: 'Service Unavailable', code: '503' };
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await screen.findByText(/Couldn't check all assigned fields/);
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(await screen.findByRole('button', { name: 'Complete Job' })).toBeEnabled();
  expect(screen.queryByText("Couldn't load your jobs")).not.toBeInTheDocument();
  expect(fixtures.toast).not.toHaveBeenCalledWith('error', 'Failed to load your jobs');
});

it('clears the job list when a map recheck is refused for lost access', async () => {
  localStorage.clear();
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'Whole-job field' });
  fixtures.dispatchError = { message: 'permission denied', code: '42501' };
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(await screen.findByText("Couldn't load your jobs")).toBeInTheDocument();
  expect(screen.queryByText('J-100')).not.toBeInTheDocument();
});

it('warns that assigned fields could not be rechecked when the map reopens offline', async () => {
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'My dispatched field' });
  expect(screen.queryByText(/Couldn't check all assigned fields/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  const onlineState = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  try {
    act(() => { window.dispatchEvent(new Event('offline')); });
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(await screen.findByText(/Couldn't check all assigned fields/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload map' })).toBeDisabled();
  } finally {
    onlineState.mockRestore();
  }
});

it('pauses new pins when a boundary recheck fails and the old outlines stay on the map', async () => {
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'Whole-job field' });
  expect(map.getByRole('button', { name: 'Add marker' })).toBeEnabled();
  fixtures.geometryError = { message: 'Failed to fetch' };
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await screen.findByText(/Couldn't check all assigned fields/);
  expect(map.getByRole('heading', { name: 'Whole-job field' })).toBeInTheDocument();
  expect(map.getByRole('button', { name: 'Add marker' })).toBeDisabled();
});

it('ignores an older map assignment response after a newer job reload removes its field', async () => {
  render(fieldView());
  const map = await openMap();
  await map.findByRole('heading', { name: 'My dispatched field' });

  let finishOld = () => {};
  fixtures.jobGate = new Promise<void>((resolve) => { finishOld = resolve; });
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await waitFor(() => expect(fixtures.jobReads).toHaveBeenCalledTimes(3));

  fixtures.jobGate = null;
  fixtures.movedField = true;
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload my jobs' }));
  await waitFor(() => expect(fixtures.mapReads).toHaveBeenCalledWith('id', ['other-location']));
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  await map.findByRole('heading', { name: 'Other crew field' });

  await act(async () => finishOld());
  expect(map.queryByRole('heading', { name: 'My dispatched field' })).not.toBeInTheDocument();
  expect(map.getByRole('heading', { name: 'Other crew field' })).toBeInTheDocument();
});

it('keeps the job load error after a map recheck fails before any jobs were loaded', async () => {
  localStorage.clear();
  fixtures.dispatchError = { message: 'Failed to fetch' };
  render(fieldView());
  expect(await screen.findByText("Couldn't load your jobs")).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Map' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reload map' }));
  await waitFor(() => expect(fixtures.jobReads).toHaveBeenCalledTimes(3));
  await screen.findByRole('button', { name: 'Reload map' });
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(await screen.findByText("Couldn't load your jobs")).toBeInTheDocument();
  expect(screen.queryByText(/No jobs assigned to you right now/)).not.toBeInTheDocument();
});
