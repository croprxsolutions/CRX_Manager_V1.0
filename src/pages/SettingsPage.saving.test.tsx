/**
 * SettingsPage.saving.test.tsx — each sub-part's Save, and the Edit User confirm (style D rebuild, 2026-11-02).
 *
 * Save stays off until a value in its sub-part changes, stays on after a failed save, and turns off
 * after a successful one. The customer-notices save writes only the template that changed. A role
 * change is confirmed before admin_update_profile is called. Uses the REAL data router and blocker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';

// Same module copy for the page's useNavigate and the hook's useBlocker.
vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockFrom, mockRpc, mockUpsert, mockToast, mockCheck } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockUpsert: vi.fn(),
  mockToast: vi.fn(),
  mockCheck: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'admin-1', role: 'admin' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: mockRpc },
  assertRpcResult: <T,>(data: unknown): T => data as T,
  checkMutationResult: mockCheck,
  sanitizeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

// Live hides the sales tax and standing discount controls until commission ships (billingM4Enabled).
const billingM4 = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/billingFeatures', () => ({ billingM4Enabled: () => billingM4.on }));
import SettingsPage from './SettingsPage';

const USERS = [
  { id: 'rep-1', full_name: 'Sam Rep', email: 'sam@example.test', role: 'sales_rep', phone: '555-0100', is_active: true, denied_pages: [], updated_at: '2026-12-02T10:00:00Z' },
  { id: 'rep-2', full_name: 'Jo Rep', email: 'jo@example.test', role: 'sales_rep', phone: '555-0101', is_active: true, denied_pages: [], updated_at: '2026-12-02T10:00:00Z' },
];

function chain(data: unknown) {
  const self: Record<string, unknown> = {};
  for (const m of ['select', 'neq', 'order']) self[m] = () => self;
  self.upsert = (row: { setting_key: string }) => {
    mockUpsert(row);
    return { select: () => Promise.resolve({ data: [row], error: null, key: row.setting_key }) };
  };
  const promise = Promise.resolve({ data, error: null });
  self.then = promise.then.bind(promise);
  return self;
}

async function renderPage() {
  const router = createMemoryRouter([{ path: '/settings', element: <SettingsPage /> }], { initialEntries: ['/settings'] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { name: /Billing/ });
}

// The section's own Save comes first; a phone-only pinned copy of it follows at the end of the page.
const saveButton = (name: string) => screen.getAllByRole('button', { name })[0];
const pinnedSave = () => document.querySelector<HTMLButtonElement>('[data-pinned-action] button');

describe('SettingsPage — per-part Save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => chain(table === 'profiles' ? USERS : []));
    mockRpc.mockResolvedValue({ data: {}, error: null });
  });

  it('turns Save on after an edit and off after a successful save', async () => {
    await renderPage();
    expect(saveButton('Save defaults')).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Remind when unpaid after'), { target: { value: '45' } });
    expect(saveButton('Save defaults')).toBeEnabled();
    expect(saveButton('Save fuel surcharge')).toBeDisabled();

    fireEvent.click(saveButton('Save defaults'));
    await waitFor(() => expect(saveButton('Save defaults')).toBeDisabled());
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ setting_key: 'ar_reminder_days', setting_value: '45' }));
  });

  it('keeps Save on when the save fails', async () => {
    mockCheck.mockImplementation((result: { key?: string }) => {
      if (result.key === 'ar_reminder_days') throw new Error('forced failure');
    });
    await renderPage();
    fireEvent.change(screen.getByLabelText('Remind when unpaid after'), { target: { value: '45' } });
    fireEvent.click(saveButton('Save defaults'));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'forced failure'));
    expect(saveButton('Save defaults')).toBeEnabled();
  });

  it('writes only the notice template that changed', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('After spraying'), { target: { value: 'Done on your fields' } });
    fireEvent.click(saveButton('Save notices'));
    await waitFor(() => expect(saveButton('Save notices')).toBeDisabled());
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][0].setting_key).toBe('post_application_notice_template');
  });
});

describe('SettingsPage — phone controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheck.mockReset(); // an earlier test makes the reminder save fail
    mockFrom.mockImplementation((table: string) => chain(table === 'profiles' ? USERS : []));
    mockRpc.mockResolvedValue({ data: {}, error: null });
  });

  it("shows the pinned Save only while a section has changes, and it runs the section's own Save", async () => {
    await renderPage();
    expect(pinnedSave()).toBeNull();

    fireEvent.change(screen.getByLabelText('Header company name'), { target: { value: 'North Farm' } });
    fireEvent.change(screen.getByLabelText('Remind when unpaid after'), { target: { value: '45' } });
    // Page order: Reminders and quote defaults comes before the field sheet.
    expect(pinnedSave()).toHaveTextContent('Save defaults');

    fireEvent.click(pinnedSave()!);
    await waitFor(() => expect(pinnedSave()).toHaveTextContent('Save field sheet'));
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ setting_key: 'ar_reminder_days', setting_value: '45' }));
    expect(mockUpsert).not.toHaveBeenCalledWith(expect.objectContaining({ setting_key: 'applicator_sheet_custom' }));
  });

  it('steps the day boxes by one and never below 1 or above 3650', async () => {
    await renderPage();
    const reminder = screen.getByLabelText('Remind when unpaid after');
    fireEvent.click(screen.getByRole('button', { name: 'More reminder days' }));
    expect(reminder).toHaveValue(31);
    fireEvent.change(reminder, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fewer reminder days' }));
    expect(reminder).toHaveValue(1);
    fireEvent.change(reminder, { target: { value: '1e3' } });
    fireEvent.click(screen.getByRole('button', { name: 'More reminder days' }));
    expect(reminder).toHaveValue(1001);
    fireEvent.change(reminder, { target: { value: '3650' } });
    fireEvent.click(screen.getByRole('button', { name: 'More reminder days' }));
    expect(reminder).toHaveValue(3650);

    const valid = screen.getByLabelText('Quotes valid for');
    fireEvent.click(screen.getByRole('button', { name: 'Fewer days quotes are valid' }));
    expect(valid).toHaveValue(29);
    fireEvent.change(valid, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fewer days quotes are valid' }));
    expect(valid).toHaveValue(1);
    expect(saveButton('Save defaults')).toBeEnabled();
  });
});

describe('SettingsPage — Edit User', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => chain(table === 'profiles' ? USERS : []));
    mockRpc.mockResolvedValue({ data: {}, error: null });
  });

  it('confirms a role change before calling admin_update_profile', async () => {
    await renderPage();
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit Sam Rep' })[0]);
    const dialog = screen.getByRole('dialog', { name: /Edit\s*User/ });
    expect(within(dialog).getByRole('button', { name: 'Save Changes' })).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText('Role'), { target: { value: 'driver' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    const confirm = await screen.findByRole('alertdialog', { name: /Confirm User Changes/ });
    expect(confirm).toHaveTextContent('from Sales rep to Driver');
    expect(mockRpc).not.toHaveBeenCalled();

    fireEvent.click(within(confirm).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('admin_update_profile', expect.objectContaining({
      target_user_id: 'rep-1',
      new_role: 'driver',
    })));
  });
});

describe('SettingsPage — sales tax rate (billing plan M4a)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => chain(
      table === 'profiles' ? USERS : table === 'app_settings' ? [{ setting_key: 'sales_tax_rate', setting_value: '6.25' }] : [],
    ));
    mockRpc.mockResolvedValue({ data: {}, error: null });
  });

  it('on live (billing M4 off) there is no sales tax rate to change', async () => {
    billingM4.on = false;
    try {
      await renderPage();
      expect(screen.queryByLabelText('Sales tax rate')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save sales tax' })).not.toBeInTheDocument();
      // The rest of Billing stays.
      expect(screen.getByRole('button', { name: 'Save invoice drafts' })).toBeInTheDocument();
    } finally {
      billingM4.on = true;
    }
  });

  it('shows the saved rate and saves a new one', async () => {
    await renderPage();
    const input = screen.getByLabelText('Sales tax rate');
    expect(input).toHaveValue('6.25');
    expect(saveButton('Save sales tax')).toBeDisabled();
    fireEvent.change(input, { target: { value: '7.5' } });
    fireEvent.click(saveButton('Save sales tax'));
    await waitFor(() => expect(saveButton('Save sales tax')).toBeDisabled());
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ setting_key: 'sales_tax_rate', setting_value: '7.5' }));
  });

  it('locks the rate while it saves, so a newer edit is never overwritten', async () => {
    await renderPage();
    const input = screen.getByLabelText('Sales tax rate');
    fireEvent.change(input, { target: { value: '7.5' } });
    fireEvent.click(saveButton('Save sales tax'));
    expect(input).toBeDisabled();
    await waitFor(() => expect(input).toBeEnabled());
  });

  it('comes first in Billing, with a % on the field and a live example that hides while the rate is invalid', async () => {
    await renderPage();
    const billing = document.getElementById('settings-billing') as HTMLElement;
    const parts = within(billing).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(parts).toEqual(['Sales tax', 'Automatic invoice drafts', 'Fuel surcharge', 'Reminders and quote defaults']);

    const input = screen.getByLabelText('Sales tax rate');
    expect(input.parentElement).toHaveTextContent('%');
    const example = (text: string) => screen.queryByText((_, el) => el?.tagName === 'P' && el.textContent === `Example: a $100.00 taxed sale adds ${text}`);
    expect(example('$6.25')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '7.5' } });
    expect(example('$7.50')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '6.125' } });
    expect(example('$6.13')).toBeInTheDocument();
    for (const bad of ['6.25%', '', '100', '6.1234']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(screen.queryByText(/^Example: a \$100\.00 taxed sale/)).not.toBeInTheDocument();
    }
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it('refuses a rate that is not a plain percentage before saving', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Sales tax rate'), { target: { value: '6.25%' } });
    fireEvent.click(saveButton('Save sales tax'));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('0 to 99.999')));
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

function openUser(name: string) {
  fireEvent.click(screen.getAllByRole('button', { name: `Edit ${name}` })[0]);
  return within(screen.getByRole('dialog', { name: /Edit\s*User/ }));
}

function changePhone(dialog: ReturnType<typeof within>, value: string) {
  fireEvent.change(dialog.getByLabelText('Phone'), { target: { value } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
}

describe('SettingsPage — concurrent edits and retries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheck.mockReset();
    mockFrom.mockImplementation((table: string) => chain(table === 'profiles' ? USERS : []));
    mockRpc.mockResolvedValue({ data: { success: true }, error: null });
  });

  it('keeps the stale user draft, reloads the list, and uses the new version after reopening', async () => {
    const latest = { ...USERS[0], is_active: false, updated_at: '2026-12-02T11:00:00Z' };
    const profiles = vi.fn().mockReturnValueOnce(USERS).mockReturnValue([latest, USERS[1]]);
    mockFrom.mockImplementation((table: string) => chain(table === 'profiles' ? profiles() : []));
    mockRpc.mockResolvedValueOnce({
      data: { code: 'PROFILE_CHANGED_SINCE_LOADED', error: 'Another admin changed this user.' }, error: null,
    });

    await renderPage();
    const dialog = openUser('Sam Rep');
    changePhone(dialog, '555-0200');
    expect(await dialog.findByRole('alert')).toHaveTextContent('Another admin changed this user.');
    expect(dialog.getByLabelText('Phone')).toHaveValue('555-0200');
    expect(dialog.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(profiles).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'admin_update_profile', {
      target_user_id: 'rep-1', p_expected_updated_at: USERS[0].updated_at,
      new_phone: '555-0200', p_idempotency_key: expect.any(String),
    });

    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    const reopened = openUser('Sam Rep');
    expect(reopened.getByLabelText('Active (can sign in)')).not.toBeChecked();
    changePhone(reopened, '555-0200');
    await waitFor(() => expect(mockRpc).toHaveBeenNthCalledWith(2, 'admin_update_profile', {
      target_user_id: 'rep-1', p_expected_updated_at: latest.updated_at,
      new_phone: '555-0200', p_idempotency_key: expect.any(String),
    }));
  });

  it('sends a blank phone and preserves the original key across changed payloads and users', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Lost reply'))
      .mockRejectedValueOnce(new Error('Lost second reply'))
      .mockRejectedValueOnce(new Error('Lost other reply'));
    await renderPage();
    const sam = openUser('Sam Rep');
    changePhone(sam, '');
    await waitFor(() => expect(sam.getByRole('button', { name: 'Save Changes' })).toBeEnabled());
    expect(mockRpc.mock.calls[0][1]).toMatchObject({ target_user_id: 'rep-1', new_phone: '' });
    changePhone(sam, '555-0200');
    await waitFor(() => expect(sam.getByRole('button', { name: 'Save Changes' })).toBeEnabled());
    fireEvent.click(sam.getByRole('button', { name: 'Cancel' }));

    const jo = openUser('Jo Rep');
    changePhone(jo, '');
    await waitFor(() => expect(jo.getByRole('button', { name: 'Save Changes' })).toBeEnabled());
    fireEvent.click(jo.getByRole('button', { name: 'Cancel' }));

    changePhone(openUser('Sam Rep'), '');
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'User updated successfully'));
    const keys = mockRpc.mock.calls.map(([, args]) => args.p_idempotency_key);
    expect(new Set(keys.slice(0, 3)).size).toBe(3);
    expect(keys[3]).toBe(keys[0]);
  });

  it('writes only the changed company key and compares the loaded value', async () => {
    const company = mockCompany({ company_phone: '555-0100', company_email: 'old@example.test' });
    await renderPage();
    company.set('company_email', 'new@example.test');

    fireEvent.change(screen.getByLabelText('Company phone'), { target: { value: '555-0101' } });
    fireEvent.click(saveButton('Save company details'));
    await waitFor(() => expect(saveButton('Save company details')).toBeDisabled());
    expect(company.update).toHaveBeenCalledExactlyOnceWith('company_phone', '555-0100', '555-0101');
    expect(company.get('company_email')).toBe('new@example.test');
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it('does not overwrite a company setting another admin created after load', async () => {
    const company = mockCompany({});
    await renderPage();
    company.set('company_phone', '555-0100');

    const phone = screen.getByLabelText('Company phone');
    fireEvent.change(phone, { target: { value: '555-0101' } });
    fireEvent.click(saveButton('Save company details'));

    expect(await screen.findByRole('alert')).toHaveTextContent('555-0100');
    expect(phone).toHaveValue('555-0101');
    expect(company.get('company_phone')).toBe('555-0100');
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ setting_key: 'company_phone', setting_value: '555-0101' }),
      { onConflict: 'setting_key', ignoreDuplicates: true },
    );
  });

  it('reloads a conflicting value, keeps the draft, and retries only the field that did not save', async () => {
    const company = mockCompany({ company_phone: '555-0100', company_email: 'old@example.test' });
    await renderPage();
    company.set('company_email', 'new@example.test');

    const email = screen.getByLabelText('Company email');
    fireEvent.change(email, { target: { value: 'draft@example.test' } });
    fireEvent.change(screen.getByLabelText('Company phone'), { target: { value: '555-0101' } });
    fireEvent.click(saveButton('Save company details'));

    expect(await screen.findByRole('alert')).toHaveTextContent('new@example.test');
    expect(email).toHaveValue('draft@example.test');
    expect(company.get('company_phone')).toBe('555-0101');
    expect(company.get('company_email')).toBe('new@example.test');
    expect(company.reload).toHaveBeenCalledExactlyOnceWith(['company_email']);

    fireEvent.click(saveButton('Save company details'));
    await waitFor(() => expect(saveButton('Save company details')).toBeDisabled());
    expect(company.update).toHaveBeenCalledTimes(3);
    expect(company.update).toHaveBeenLastCalledWith('company_email', 'new@example.test', 'draft@example.test');
  });
});

function mockCompany(initial: Record<string, string>) {
  const rows = new Map(Object.entries(initial));
  const update = vi.fn((key: string, expected: string, value: string) => {
    if (rows.get(key) !== expected) return { data: [], error: null };
    rows.set(key, value);
    return { data: [{ setting_key: key }], error: null };
  });
  const list = (keys: string[]) => keys.flatMap((key) =>
    rows.has(key) ? [{ setting_key: key, setting_value: rows.get(key) }] : []);
  const reload = vi.fn((keys: string[]) => ({ data: list(keys), error: null }));
  mockFrom.mockImplementation((table: string) => {
    if (table === 'profiles') return chain(USERS);
    return {
      select: (columns: string) => columns === '*' ? Promise.resolve({ data: list([...rows.keys()]), error: null }) : {
        in: (_column: string, keys: string[]) => Promise.resolve(reload(keys)),
      },
      upsert: (row: { setting_key: string; setting_value: string }, options: { ignoreDuplicates?: boolean }) => ({
        select: () => {
          mockUpsert(row, options);
          if (options.ignoreDuplicates && rows.has(row.setting_key)) return Promise.resolve({ data: [], error: null });
          rows.set(row.setting_key, row.setting_value);
          return Promise.resolve({ data: [row], error: null });
        },
      }),
      update: ({ setting_value }: { setting_value: string }) => ({
        eq: (keyColumn: string, key: string) => ({
          eq: (valueColumn: string, expected: string) => ({
            select: () => {
              expect(keyColumn).toBe('setting_key');
              expect(valueColumn).toBe('setting_value');
              return Promise.resolve(update(key, expected, setting_value));
            },
          }),
        }),
      }),
    };
  });
  return { update, reload, get: rows.get.bind(rows), set: rows.set.bind(rows) };
}
