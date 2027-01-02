import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';

const SERVICE_ROW = {
  id: 'service-1',
  name: 'Y-Drop Nitrogen',
  vehicle_id: null,
  default_rate_per_acre_cents: 1200,
  is_active: true,
  sort_order: 0,
  updated_at: '2026-12-01T10:00:00.123456+00:00',
};

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  captureException: vi.fn(),
  log: vi.fn(),
  billingReadQuery: vi.fn(),
  vendorResult: null as unknown,
  billingReadResult: { data: null as unknown, error: { message: 'network unavailable' } as unknown },
}));

vi.mock('../lib/db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    supabase: { from: mocks.from, rpc: mocks.rpc },
    supabaseUntyped: { from: mocks.from, rpc: mocks.rpc },
  };
});

vi.mock('../lib/applicationServiceBilling', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, APPLICATION_SERVICE_BILLING_DB_READY: true };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: 'admin',
    profile: { id: 'user-1', full_name: 'Test Admin', role: 'admin', is_active: true },
    user: { id: 'user-1' },
    loading: false,
  }),
}));

vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mocks.captureException } }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKeyFor: () => 'retry-key-1', resetKeyFor: vi.fn() }),
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: mocks.log }));
vi.mock('../components/customers/CustomerSearchPicker', () => ({
  default: () => <div>Customer picker</div>,
}));

function queryFor(table: string) {
  let selected = '';
  const builder: Record<string, unknown> = {};
  builder.select = (columns: string) => { selected = columns; return builder; };
  for (const method of ['eq', 'order', 'is', 'in', 'range']) builder[method] = () => builder;
  builder.single = () => Promise.resolve({ data: SERVICE_ROW, error: null });
  builder.then = (resolve: (value: unknown) => unknown) => {
    let result: unknown = { data: [], error: null };
    if (table === 'application_services' && selected.includes('bills_customer')) {
      mocks.billingReadQuery(table, selected);
      result = mocks.billingReadResult;
    } else if (table === 'vendors') {
      result = mocks.vendorResult ?? { data: [{ id: 'vendor-B', name: 'Company B', is_customer_source: false }], error: null, count: 1 };
    }
    return Promise.resolve(result).then(resolve);
  };
  return builder;
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={['/application-services/service-1']}>
    <Routes><Route path="/application-services/:id" element={children} /></Routes>
  </MemoryRouter>
);

beforeEach(() => {
  mocks.billingReadQuery.mockReset();
  mocks.vendorResult = null;
  mocks.billingReadResult = { data: null, error: { message: 'network unavailable' } };
  mocks.from.mockImplementation((table: string) => queryFor(table));
  mocks.rpc.mockImplementation((name: string) => {
    if (name === 'admin_get_application_service_costs') {
      return Promise.resolve({ data: [{ service_id: 'service-1', cost_per_acre_cents: '650' }], error: null });
    }
    return Promise.resolve({
      data: { success: true, service_id: 'service-1', created: false, updated_at: '2026-12-02T11:00:00.654321+00:00' },
      error: null,
    });
  });
  mocks.toast.mockReset();
  mocks.log.mockReset();
  mocks.captureException.mockReset();
});

afterEach(cleanup);

describe('ApplicationServiceDetail billing fields', () => {
  it('omits all billing arguments when a ready database billing read fails for an existing service', async () => {
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });

    expect(await screen.findByText('CRX bills the customer for this service: could not load')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    const outsideCompany = screen.getByLabelText('Outside company') as HTMLSelectElement;
    expect(outsideCompany.disabled).toBe(true);
    expect(mocks.billingReadQuery).toHaveBeenCalledWith('application_services', expect.stringContaining('bills_customer'));
    expect(screen.getByRole('option', { name: 'Could not load' })).toBeTruthy();
    expect(screen.getByText(/Couldn't load this service's billing settings\. They stay as they are/)).toBeTruthy();
    expect(screen.getByText(/one of the billing settings that could not load\. It stays as it is\./)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Sort Order'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'admin_save_application_service',
      expect.objectContaining({ p_sort_order: 42 }),
    ));
    const saveCall = mocks.rpc.mock.calls.find((call) => call[0] === 'admin_save_application_service');
    expect(saveCall?.[1]).toEqual({
      p_name: 'Y-Drop Nitrogen',
      p_default_rate_per_acre_cents: 1200,
      p_is_active: true,
      p_sort_order: 42,
      p_vehicle_id: null,
      p_cost_per_acre_cents: 650,
      p_service_id: 'service-1',
      p_idempotency_key: 'retry-key-1',
      p_expected_updated_at: '2026-12-01T10:00:00.123456+00:00',
    });
    expect(mocks.toast).toHaveBeenCalledWith('success', 'Service saved');

    // The next save goes out on the version the first one came back with.
    fireEvent.change(screen.getByLabelText('Sort Order'), { target: { value: '43' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_save_application_service',
      expect.objectContaining({ p_sort_order: 43, p_expected_updated_at: '2026-12-02T11:00:00.654321+00:00' })));
  });

  it.each([
    ['Default Rate / Acre ($)', 'Default rate', '1e5'], ['Default Rate / Acre ($)', 'Default rate', '12-'],
    ['Cost / Acre ($)', 'Cost per acre', '1e5'], ['Cost / Acre ($)', 'Cost per acre', '6.5.0'],
  ])('refuses a mistyped %s and saves nothing, instead of saving zero', async (label, name, typed) => {
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });
    const box = await screen.findByLabelText(label);
    fireEvent.change(box, { target: { value: typed } });
    expect(box).toHaveValue(typed);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(mocks.toast).toHaveBeenCalledWith('error', `${name}: Enter a positive amount, such as $125.00.`);
    expect(mocks.rpc.mock.calls.some(([fn]) => fn === 'admin_save_application_service')).toBe(false);
  });

  it('still saves an empty rate and a typed 0 cost as $0', async () => {
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });
    fireEvent.change(await screen.findByLabelText('Default Rate / Acre ($)'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Cost / Acre ($)'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_save_application_service',
      expect.objectContaining({ p_default_rate_per_acre_cents: 0, p_cost_per_acre_cents: 0 })));
  });

  it('says nothing was saved when somebody changed the service since this tab opened it, and keeps what was typed (#2914)', async () => {
    const answer = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation((name: string, args: unknown) => (name === 'admin_save_application_service'
      ? Promise.resolve({ data: null, error: { message: 'APPLICATION_SERVICE_CHANGED: Nothing was saved.', code: 'P0001' } })
      : answer(name, args)));
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });

    fireEvent.change(await screen.findByLabelText(/Service Name/), { target: { value: 'Renamed in an old tab' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error',
      'Nothing was saved. This service was changed since you opened it. Reload it and make your changes again.'));
    expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(mocks.log).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Service Name/)).toHaveValue('Renamed in an old tab');
  });

  it('clears a company selected and saved earlier when the user clears it and saves again', async () => {
    mocks.billingReadResult = {
      data: [{
        id: 'service-1',
        bills_customer: true,
        outside_vendor_id: null,
        outside_vendor: null,
      }],
      error: null,
    };
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });

    const outsideCompany = await screen.findByLabelText('Outside company') as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Company B' });
    expect(outsideCompany.disabled).toBe(false);
    // Locked with its reason, not "failed to load": the database refuses "not billed" for now.
    const billed = screen.getByRole('checkbox', { name: 'CRX bills the customer for this service' });
    expect(billed).toBeDisabled();
    expect(billed).toBeChecked();
    expect(billed).toHaveAccessibleDescription(/^Locked on for now: every invoice still charges the service fee/);

    fireEvent.change(outsideCompany, { target: { value: 'vendor-B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'admin_save_application_service',
      expect.objectContaining({
        p_bills_customer: null,
        p_outside_vendor_id: 'vendor-B',
        p_clear_outside_vendor: false,
      }),
    ));

    fireEvent.change(outsideCompany, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(3));

    const saves = mocks.rpc.mock.calls.filter((call) => call[0] === 'admin_save_application_service');
    expect(saves).toHaveLength(2);
    expect(saves[1][1]).toEqual(expect.objectContaining({
      p_outside_vendor_id: null,
      p_clear_outside_vendor: true,
      p_idempotency_key: 'retry-key-1',
    }));
  });

  it('keeps billing settings when saving an unrelated service edit', async () => {
    mocks.billingReadResult = {
      data: [{
        id: 'service-1',
        bills_customer: true,
        outside_vendor_id: 'vendor-B',
        outside_vendor: { name: 'Company B' },
      }],
      error: null,
    };
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });

    await screen.findByLabelText('CRX bills the customer for this service');
    fireEvent.change(screen.getByLabelText(/Service Name/), { target: { value: 'Y-Drop Nitrogen Updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'admin_save_application_service',
      expect.objectContaining({ p_name: 'Y-Drop Nitrogen Updated' }),
    ));
    const saveCall = mocks.rpc.mock.calls.find((call) => call[0] === 'admin_save_application_service');
    expect(saveCall?.[1]).toEqual(expect.objectContaining({ p_bills_customer: null }));
    expect(saveCall?.[1]).toMatchObject({ p_outside_vendor_id: null, p_clear_outside_vendor: false });
  });

  it('keeps the saved company, and says so, when only the company list fails to load', async () => {
    mocks.billingReadResult = {
      data: [{ id: 'service-1', bills_customer: true, outside_vendor_id: 'vendor-B', outside_vendor: { name: 'Company B' } }],
      error: null,
    };
    mocks.vendorResult = { data: null, error: { message: 'network unavailable' } };
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(<ApplicationServiceDetail />, { wrapper });

    const outsideCompany = await screen.findByLabelText('Outside company') as HTMLSelectElement;
    expect(outsideCompany.disabled).toBe(true);
    expect(screen.getByRole('option', { name: 'Company B' })).toBeTruthy();
    expect(screen.getByText(/Couldn't load outside companies/)).toBeTruthy();
    expect(screen.getByText(/^Locked on for now/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Sort Order'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_save_application_service',
      expect.objectContaining({ p_bills_customer: null, p_outside_vendor_id: null, p_clear_outside_vendor: false })));
  });

  it('sends the chosen company and no billing answer for a new service', async () => {
    const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
    render(
      <MemoryRouter initialEntries={['/application-services/new']}>
        <Routes><Route path="/application-services/:id" element={<ApplicationServiceDetail />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('option', { name: 'Company B' });
    fireEvent.change(screen.getByLabelText(/Service Name/), { target: { value: 'Invented Airplane' } });
    fireEvent.change(screen.getByLabelText('Outside company'), { target: { value: 'vendor-B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Service' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_save_application_service',
      expect.objectContaining({ p_service_id: null, p_bills_customer: null, p_outside_vendor_id: 'vendor-B', p_clear_outside_vendor: false })));
  });

  describe('a create retried after a lost reply', () => {
    const create = async (firstError: unknown, failures = 1) => {
      let saves = 0;
      mocks.rpc.mockImplementation((name: string) => {
        if (name === 'admin_save_application_service') saves += 1;
        return Promise.resolve(name === 'admin_save_application_service' && saves <= failures
          ? { data: null, error: firstError }
          : { data: name === 'admin_save_application_service' ? { success: true, service_id: 'service-1', created: true } : [], error: null });
      });
      const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
      render(
        <MemoryRouter initialEntries={['/application-services/new']}>
          <Routes><Route path="/application-services/:id" element={<ApplicationServiceDetail />} /></Routes>
        </MemoryRouter>,
      );
      await screen.findByRole('option', { name: 'Company B' });
      fireEvent.change(screen.getByLabelText(/Service Name/), { target: { value: 'Invented Airplane' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create Service' }));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.anything()));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Create Service' })).toBeEnabled());
    };
    const retry = () => fireEvent.click(screen.getByRole('button', { name: 'Create Service' }));
    const lostReply = { message: 'TypeError: Failed to fetch', code: '' };

    it('never claims a changed company was saved: it opens the service and asks for the later changes again', async () => {
      await create(lostReply);
      fireEvent.change(screen.getByLabelText('Outside company'), { target: { value: 'vendor-B' } });
      retry();
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('warning', 'An earlier save may already have created this service. Opening it now: check it, and re-enter any later changes.'));
      expect(mocks.toast).not.toHaveBeenCalledWith('success', 'Application service created');
      // The reply may be the earlier service, so the activity entry claims no name.
      expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ description: 'Application service created', entityId: 'service-1' }));
      expect(await screen.findByRole('button', { name: 'Save Changes' })).toBeTruthy();
    });

    it('warns after two different forms went unanswered, whichever one is sent again', async () => {
      await create(lostReply, 2);
      const company = screen.getByLabelText('Outside company');
      fireEvent.change(company, { target: { value: 'vendor-B' } });
      retry();
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Create Service' })).toBeEnabled());
      // Back to the first form: the second one may be the one that saved.
      fireEvent.change(company, { target: { value: '' } });
      retry();
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('warning', expect.stringMatching(/^An earlier save may already/)));
      expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
    });

    it.each([
      ['the form is unchanged', lostReply, false],
      ['the first try was refused, so nothing had saved', { message: 'OUTSIDE_VENDOR_INVALID: pick an active outside company', code: 'P0001' }, true],
    ])('says created when %s', async (_name, firstError, change) => {
      await create(firstError);
      if (change) fireEvent.change(screen.getByLabelText('Outside company'), { target: { value: 'vendor-B' } });
      retry();
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Application service created'));
      expect(mocks.toast).not.toHaveBeenCalledWith('warning', expect.anything());
    });
  });

  describe('an edit after a save that got no answer', () => {
    const lostReply = { message: 'TypeError: Failed to fetch', code: '' };
    const refused = { message: 'OUTSIDE_VENDOR_INVALID: pick an active outside company', code: 'P0001' };
    const sent = () => mocks.rpc.mock.calls.filter(([name]) => name === 'admin_save_application_service').map(([, args]) => args);
    const open = async (firstError: unknown) => {
      mocks.billingReadResult = { data: [{ id: 'service-1', bills_customer: true, outside_vendor_id: null, outside_vendor: null }], error: null };
      const answer = mocks.rpc.getMockImplementation()!;
      mocks.rpc.mockImplementation((name: string, args: unknown) => (name === 'admin_save_application_service' && sent().length === 1
        ? Promise.resolve({ data: null, error: firstError }) : answer(name, args)));
      const { default: ApplicationServiceDetail } = await import('./ApplicationServiceDetail');
      render(<ApplicationServiceDetail />, { wrapper });
      await screen.findByRole('option', { name: 'Company B' });
    };
    const saveWith = async (label: string, value: string) => {
      const count = sent().length;
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
      await waitFor(() => expect(sent()).toHaveLength(count + 1));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled());
    };

    it('sends the company itself when it is put back, because the unanswered one may be stored', async () => {
      await open(lostReply);
      await saveWith('Outside company', 'vendor-B');
      await saveWith('Outside company', '');
      expect(sent()[1]).toMatchObject({ p_outside_vendor_id: null, p_clear_outside_vendor: true });
      expect(mocks.toast).toHaveBeenCalledWith('success', 'Service saved');
      // Confirmed now, so an unrelated edit keeps the company again.
      await saveWith('Sort Order', '7');
      expect(sent()[2]).toMatchObject({ p_outside_vendor_id: null, p_clear_outside_vendor: false });
    });

    it('asks for a reload when the unanswered save had gone through, because the service is newer than this form', async () => {
      await open(lostReply);
      await saveWith('Outside company', 'vendor-B');
      // The database refuses a changed edit under a spent key instead of replaying the old success:
      // the edit's operation holds its payload (20270419180000), and check_idempotency compares it (20260714230000).
      const answer = mocks.rpc.getMockImplementation()!;
      // The retry under a new key then meets the version check (20270506170000).
      const refusals = ['IDEMPOTENCY_CROSS_OP_KEY_REUSE: idempotency_key is already in use', 'APPLICATION_SERVICE_CHANGED: Nothing was saved.'];
      mocks.rpc.mockImplementation((name: string, args: unknown) => (name === 'admin_save_application_service' && refusals.length > 0
        ? Promise.resolve({ data: null, error: { message: refusals.shift(), code: 'P0001' } })
        : answer(name, args)));
      fireEvent.change(screen.getByLabelText('Outside company'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', 'This save was not stored, but your earlier one may have been. Reload the service, check it, and make your later changes again.'));
      expect(mocks.toast).not.toHaveBeenCalledWith('success', expect.anything());
      expect(sent()).toHaveLength(3);
      expect(sent()[2]).toMatchObject({ p_outside_vendor_id: null, p_clear_outside_vendor: true });
    });

    it.each([
      ['the database refused it', refused, 'Outside company', 'vendor-B', ''],
      ['it had not changed the company', lostReply, 'Sort Order', '7', '8'],
    ])('still leaves the company alone when %s', async (_name, error, label, first, second) => {
      await open(error);
      await saveWith(label, first);
      await saveWith(label, second);
      expect(sent()[1]).toMatchObject({ p_outside_vendor_id: null, p_clear_outside_vendor: false });
    });
  });
});
