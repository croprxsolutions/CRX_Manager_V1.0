/**
 * SettingsPage.lateReplies.test.tsx: a slow or lost reply on Settings > Users stays with the form that sent it
 * (#3792 Try again, #3793 Add User, #3795 Set Password). Invented people only; every request is simulated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';

// Same module copy for the page's useNavigate and the hook's useBlocker.
vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockRpc, mockEmailLookup, mockUsersRead, mockToast, mockGetSession, mockCapture, mockLog } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockEmailLookup: vi.fn(),
  mockUsersRead: vi.fn(),
  mockToast: vi.fn(),
  mockGetSession: vi.fn(),
  mockCapture: vi.fn(),
  mockLog: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'admin-1', role: 'admin' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/db', () => ({
  supabase: {
    from: (table: string) => (table === 'profiles'
      ? { select: () => ({ neq: () => ({ order: mockUsersRead }), eq: () => ({ maybeSingle: mockEmailLookup }) }) }
      : { select: () => Promise.resolve({ data: [], error: null }) }),
    rpc: mockRpc,
    auth: { getSession: mockGetSession },
  },
  assertRpcResult: <T,>(data: unknown): T => data as T,
  checkMutationResult: vi.fn(),
  sanitizeError: (err: unknown) => String(err),
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mockCapture } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: mockLog }));
vi.mock('../lib/billingFeatures', () => ({ billingM4Enabled: () => true }));
import SettingsPage from './SettingsPage';

const person = (id: string, full_name: string) => ({
  id, full_name, email: `${id}@example.test`, role: 'sales_rep', phone: null, is_active: true, denied_pages: [], updated_at: '2026-12-02T10:00:00Z',
});
const USERS = [person('sam', 'Sam Rep'), person('jo', 'Jo Rep')];
const FIRST_PASS = 'invented-first';
const NEWER_PASS = 'invented-newer';

const reply = (body: unknown, ok = true, status = ok ? 200 : 400) => ({ ok, status, json: async () => body }) as Response;
const usersOk = () => Promise.resolve({ data: USERS, error: null });
const usersFailed = () => Promise.resolve({ data: null, error: new Error('offline') });

async function renderPage() {
  const router = createMemoryRouter([{ path: '/settings', element: <SettingsPage /> }], { initialEntries: ['/settings'] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { name: /Billing/ });
}

const type = (dialog: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const press = (dialog: HTMLElement, name: string) => fireEvent.click(within(dialog).getByRole('button', { name }));

let fetchSpy: ReturnType<typeof vi.spyOn>;
/** The next request waits until the test answers it. */
function holdRequest() {
  const held = Promise.withResolvers<Response>();
  fetchSpy.mockImplementationOnce(() => held.promise);
  return held;
}
const sent = (times: number) => waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(times));
const settle = (run: () => void) => act(async () => { run(); });

beforeEach(() => {
  vi.clearAllMocks();
  mockUsersRead.mockReset().mockImplementation(usersOk);
  mockEmailLookup.mockReset().mockResolvedValue({ data: null, error: null });
  mockGetSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'invented' } } });
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch'));
});
afterEach(() => {
  // A typed password never reaches a message, Sentry or the activity log.
  const seen = [...mockToast.mock.calls, ...mockCapture.mock.calls, ...mockLog.mock.calls].flat()
    .map((part) => (part instanceof Error ? part.message : JSON.stringify(part))).join(' ');
  expect(seen).not.toContain(FIRST_PASS);
  expect(seen).not.toContain(NEWER_PASS);
  vi.restoreAllMocks();
});

describe('Settings Users: Try again (#3792)', () => {
  it('sends one request per retry, says it is loading, and works again after another failure', async () => {
    mockUsersRead.mockImplementation(usersFailed);
    await renderPage();
    const second = Promise.withResolvers<{ data: null; error: Error }>();
    mockUsersRead.mockReturnValueOnce(second.promise);

    const retry = await screen.findByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    const waiting = screen.getByRole('button', { name: 'Trying again…' });
    expect(waiting).toHaveAttribute('aria-disabled', 'true');
    expect(waiting).toHaveFocus();
    fireEvent.click(waiting);
    fireEvent.click(waiting);
    expect(mockUsersRead).toHaveBeenCalledTimes(2);

    await settle(() => second.resolve({ data: null, error: new Error('offline') }));
    const again = screen.getByRole('button', { name: 'Try again' });
    expect(again).toHaveFocus();
    mockUsersRead.mockImplementation(usersOk);
    fireEvent.click(again);
    await screen.findAllByRole('button', { name: 'Edit Sam Rep' });
    expect(mockUsersRead).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('group', { name: 'User list' })).toHaveFocus();
  });

  it('shows the failed state, with a working retry, when the read throws', async () => {
    mockUsersRead.mockImplementation(() => Promise.reject(new Error('thrown')));
    await renderPage();
    mockUsersRead.mockImplementation(usersOk);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findAllByRole('button', { name: 'Edit Sam Rep' });
  });

  it('keeps waiting for the newest read when an older one ends first', async () => {
    await renderPage();
    const reads = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
    reads.forEach((read) => mockUsersRead.mockReturnValueOnce(read.promise));
    // Two lost Add User replies each reload the list.
    for (const count of [1, 2]) {
      const dialog = count === 1 ? openAddUser() : screen.getByRole('dialog', { name: /Add/ });
      if (count === 1) fillAddUser(dialog, 'Ann First', FIRST_PASS);
      press(dialog, 'Create User');
      await waitFor(() => expect(mockUsersRead).toHaveBeenCalledTimes(1 + count));
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create User' })).toBeEnabled());
    }
    await settle(() => reads[0].resolve({ data: null, error: new Error('offline') }));
    expect(screen.queryByText('Users could not be loaded')).toBeNull();
    await settle(() => reads[1].resolve({ data: USERS, error: null }));
    expect(screen.getAllByText('Sam Rep').length).toBeGreaterThan(0);
  });
});

function openAddUser() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Add User' })[0]);
  return screen.getByRole('dialog', { name: /Add/ });
}
function fillAddUser(dialog: HTMLElement, name: string, password: string) {
  type(dialog, 'Full Name', name);
  type(dialog, 'Email', `${name.split(' ')[0].toLowerCase()}@example.test`);
  type(dialog, 'Password', password);
}
const created = () => reply({ user: { id: 'new-1' }, activated: true });

describe('Settings Add User: late replies (#3793)', () => {
  async function submitFirst() {
    await renderPage();
    const held = holdRequest();
    const dialog = openAddUser();
    fillAddUser(dialog, 'Ann First', FIRST_PASS);
    press(dialog, 'Create User');
    await sent(1);
    return { dialog, held };
  }

  it('leaves a newer draft open and untouched when the earlier save finishes', async () => {
    const { dialog, held } = await submitFirst();
    press(dialog, 'Cancel');
    const newer = openAddUser();
    fillAddUser(newer, 'Bob Second', NEWER_PASS);
    expect(within(newer).getByRole('status')).toHaveTextContent('Creating Ann First…');

    await settle(() => held.resolve(created()));
    expect(mockToast).toHaveBeenCalledWith('success', 'User Ann First created');
    const kept = within(screen.getByRole('dialog', { name: /Add/ }));
    expect(kept.getByLabelText('Full Name')).toHaveValue('Bob Second');
    expect(kept.getByLabelText('Email')).toHaveValue('bob@example.test');
    expect(kept.getByLabelText('Password')).toHaveValue(NEWER_PASS);
    expect(kept.getByRole('button', { name: 'Create User' })).toBeEnabled();
  });

  it('closes and clears the draft it saved when nothing newer was typed', async () => {
    const { held } = await submitFirst();
    await settle(() => held.resolve(created()));
    expect(screen.queryByRole('dialog', { name: /Add/ })).toBeNull();
    expect(within(openAddUser()).getByLabelText('Password')).toHaveValue('');
  });

  it('starts fresh after a newer, unsent draft is dismissed while the earlier save runs', async () => {
    const { dialog, held } = await submitFirst();
    type(dialog, 'Full Name', 'Bob Second');
    press(dialog, 'Cancel');
    const fresh = openAddUser();
    expect(within(fresh).getByLabelText('Full Name')).toHaveValue('');
    expect(within(fresh).getByLabelText('Password')).toHaveValue('');
    await settle(() => held.resolve(created()));
    expect(screen.getByRole('dialog', { name: /Add/ })).toBeInTheDocument();
  });

  it('names the person a late failure belongs to', async () => {
    const { dialog, held } = await submitFirst();
    type(dialog, 'Full Name', 'Bob Second');
    await settle(() => held.resolve(reply({ error: 'Invalid email' }, false)));
    expect(mockToast).toHaveBeenCalledWith('error', 'Ann First was not added: Invalid email');
    expect(within(dialog).getByLabelText('Full Name')).toHaveValue('Bob Second');
  });

  it('says a lost reply may have created the login, and reloads the list', async () => {
    const { dialog, held } = await submitFirst();
    await settle(() => held.reject(new Error('Failed to fetch')));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^No clear reply for Ann First: .*may or may not have been created/));
    expect(mockUsersRead).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByLabelText('Full Name')).toHaveValue('Ann First');
    expect(within(dialog).getByRole('button', { name: 'Create User' })).toBeEnabled();
  });

  it.each([
    ['a 504 with an error body', { error: 'upstream timed out' }, 504],
    ['a refusal with no reason', { message: 'odd' }, 400],
  ])('does not claim the person was not added after %s', async (_name, body, status) => {
    const { held } = await submitFirst();
    await settle(() => held.resolve(reply(body, false, status)));
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^No clear reply for Ann First: .*may or may not have been created/));
    expect(mockUsersRead).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['finds nothing', () => Promise.resolve({ data: null, error: null })],
    ['throws', () => Promise.reject(new Error('offline'))],
  ])('says the login already exists when a retry is told so and the lookup %s', async (_name, lookup) => {
    mockEmailLookup.mockImplementation(lookup);
    const { held } = await submitFirst();
    await settle(() => held.resolve(reply({ error: 'A user with this email address has already been registered' }, false)));
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith('error', 'A login for ann@example.test already exists. Check the user list before trying again.');
    expect(mockUsersRead).toHaveBeenCalledTimes(2);
  });

  describe('created but not activated', () => {
    const notActivated = () => reply({ user: { id: 'new-1' }, activated: false });
    beforeEach(() => { mockRpc.mockResolvedValue({ data: { error: 'refused' }, error: null }); });

    it('clears the draft it sent, password included', async () => {
      const { held } = await submitFirst();
      await settle(() => held.resolve(notActivated()));
      expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('was created but could not be confirmed active'));
      expect(screen.queryByRole('dialog', { name: /Add/ })).toBeNull();
      const fresh = within(openAddUser());
      expect(fresh.getByLabelText('Full Name')).toHaveValue('');
      expect(fresh.getByLabelText('Password')).toHaveValue('');
    });

    it('keeps newer typing', async () => {
      const { dialog, held } = await submitFirst();
      fillAddUser(dialog, 'Bob Second', NEWER_PASS);
      await settle(() => held.resolve(notActivated()));
      expect(within(dialog).getByLabelText('Full Name')).toHaveValue('Bob Second');
      expect(within(dialog).getByLabelText('Password')).toHaveValue(NEWER_PASS);
    });
  });
});

describe('Settings Set Password: late replies (#3795)', () => {
  function openSetPassword(name: string) {
    fireEvent.click(screen.getAllByRole('button', { name: `Edit ${name}` })[0]);
    press(screen.getByRole('dialog', { name: /Edit/ }), 'Set Password');
    return screen.getByRole('dialog', { name: /Set/ });
  }
  function fillPassword(dialog: HTMLElement, password: string) {
    type(dialog, 'New Password', password);
    type(dialog, 'Confirm Password', password);
  }
  async function submitForSam() {
    await renderPage();
    const held = holdRequest();
    const dialog = openSetPassword('Sam Rep');
    fillPassword(dialog, FIRST_PASS);
    press(dialog, 'Update Password');
    await sent(1);
    return { dialog, held };
  }

  it("leaves another person's newer form open and untouched, and names who was saved", async () => {
    const { dialog, held } = await submitForSam();
    press(dialog, 'Cancel');
    const newer = openSetPassword('Jo Rep');
    fillPassword(newer, NEWER_PASS);
    expect(within(newer).getByRole('status')).toHaveTextContent('Saving the password for Sam Rep…');

    await settle(() => held.resolve(reply({ success: true })));
    expect(mockToast).toHaveBeenCalledWith('success', 'Password updated for Sam Rep');
    const kept = within(screen.getByRole('dialog', { name: /Set/ }));
    expect(kept.getByText('Jo Rep')).toBeInTheDocument();
    expect(kept.getByLabelText('New Password')).toHaveValue(NEWER_PASS);
    expect(kept.getByLabelText('Confirm Password')).toHaveValue(NEWER_PASS);

    // The kept form still saves, and to Jo.
    fetchSpy.mockResolvedValueOnce(reply({ success: true }));
    fireEvent.click(kept.getByRole('button', { name: 'Update Password' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Password updated for Jo Rep'));
    const body = JSON.parse((fetchSpy.mock.calls[1] as [string, RequestInit])[1].body as string) as { user_id: string };
    expect(body.user_id).toBe('jo');
    expect(screen.queryByRole('dialog', { name: /Set/ })).toBeNull();
  });

  it('keeps newer typing for the same person', async () => {
    const { dialog, held } = await submitForSam();
    fillPassword(dialog, NEWER_PASS);
    await settle(() => held.resolve(reply({ success: true })));
    expect(within(dialog).getByLabelText('New Password')).toHaveValue(NEWER_PASS);
  });

  it('names the person when a late save is refused', async () => {
    const { held } = await submitForSam();
    await settle(() => held.resolve(reply({ error: 'User not found' }, false)));
    expect(mockToast).toHaveBeenCalledWith('error', 'Password for Sam Rep: User not found');
  });

  it('says a gateway failure with no reason may have changed the password', async () => {
    const { held } = await submitForSam();
    await settle(() => held.resolve(reply({ message: 'timeout' }, false, 504)));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^No clear reply for Sam Rep: .*may or may not have changed/));
  });

  it('says a lost reply may have changed the password, and can be tried again', async () => {
    const { dialog, held } = await submitForSam();
    await settle(() => held.reject(new Error('Failed to fetch')));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^No clear reply for Sam Rep: .*may or may not have changed/));
    expect(within(dialog).getByRole('button', { name: 'Update Password' })).toBeEnabled();
  });
});
