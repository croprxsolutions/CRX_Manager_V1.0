import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';
import type { InvoiceStatus } from '../../types';
import { POST_LIST_CHANGED_MESSAGE } from '../../lib/invoiceBatchPosting';
import FieldInvoicesListPanel from './FieldInvoicesListPanel';
import FieldInvoicesPostedPanel from './FieldInvoicesPostedPanel';
import FieldInvoicesUnpostedPanel from './FieldInvoicesUnpostedPanel';

const { credit, mockFrom, mockRpc, mockSendEmail, mockToast } = vi.hoisted(() => ({
  credit: { wait: Promise.resolve() },
  mockFrom: vi.fn(),
  mockRpc: vi.fn<(name: string, args: { p_invoice_id: string; p_idempotency_key: string }) => unknown>(),
  mockSendEmail: vi.fn<typeof import('../../lib/emailService').sendEmail>(),
  mockToast: vi.fn(),
}));

vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(),
  supabase: {
    from: (table: string) => mockFrom(table === 'invoices_postable' ? 'invoices' : table),
    rpc: mockRpc,
  },
  // The credit check before the post question: no customer here has a limit.
  supabaseUntyped: { rpc: async () => { await credit.wait; return { data: { credit_limit_cents: null, exposure_cents: 0 }, error: null }; } },
}));
vi.mock('../../lib/emailService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/emailService')>(),
  sendEmail: mockSendEmail,
}));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin' } }),
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const customer = { id: 'customer-1', farm_name: 'Example Farm', email: 'billing@example.test' };

function fieldInvoice(invoiceNumber: string, status: InvoiceStatus, totalCents = 1005) {
  const paidCents = status === 'paid' ? totalCents : 0;
  return {
    id: invoiceNumber,
    invoice_number: invoiceNumber,
    invoice_post_version: `v1:${invoiceNumber}`,
    invoice_type: 'field_application',
    invoice_date: '2026-10-03',
    created_at: '2026-10-03T15:00:00Z',
    season: 2027,
    customer_id: customer.id,
    customer,
    status,
    deleted_at: null,
    invoice_group_id: null,
    send_disposition: 'normal',
    total_amount_cents: totalCents,
    paid_amount_cents: paidCents,
    balance_cents: totalCents - paidCents,
  };
}

let invoices: ReturnType<typeof fieldInvoice>[];

function renderPanel(panel: React.ReactElement) {
  render(<MemoryRouter>{panel}</MemoryRouter>);
}

function invoiceCheckbox(invoiceNumber: string) {
  return within(screen.getByRole('table')).getByRole('checkbox', { name: `Select invoice ${invoiceNumber}` });
}

async function confirmAction(openLabel: string, confirmLabel: string) {
  const openButton = await screen.findByRole('button', { name: openLabel });
  expect(openButton).toBeEnabled();
  fireEvent.click(openButton);
  const dialog = await screen.findByRole('alertdialog');
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: confirmLabel }));
  });
}

describe('Field invoice panel actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockReset();
    mockSendEmail.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-09T12:00:00'));
    invoices = [];
    mockFrom.mockImplementation((table: string) => {
      if (table === 'invoices') return buildInMemoryQuery(invoices);
      if (table === 'customers') return buildInMemoryQuery([customer]);
      if (table === 'invoice_items') {
        return buildInMemoryQuery(invoices.map((invoice) => ({
          invoice_id: invoice.id,
          description: 'Field application',
          quantity: 1,
          unit_price_cents: invoice.total_amount_cents,
          extended_cents: invoice.total_amount_cents,
        })));
      }
      return buildInMemoryQuery([]);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['is read', 'cannot be read'])('says the list changed when other invoices were ticked meanwhile, also when the limit %s', async (limit) => {
    invoices = [fieldInvoice('FA-A', 'draft'), fieldInvoice('FA-B', 'draft')];
    let answered = () => {};
    credit.wait = new Promise<void>((done, fail) => { answered = limit === 'is read' ? done : () => fail(new Error('connection reset')); });
    renderPanel(<FieldInvoicesUnpostedPanel />);
    await screen.findByRole('table');
    fireEvent.click(invoiceCheckbox('FA-A'));
    fireEvent.click(await screen.findByRole('button', { name: 'Post 1 invoice…' }));
    fireEvent.click(invoiceCheckbox('FA-B'));
    await act(async () => answered());
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', POST_LIST_CHANGED_MESSAGE));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.anything());
    expect(mockRpc).not.toHaveBeenCalled();
    credit.wait = Promise.resolve();
  });

  it('reuses the post key after a failed request and starts fresh after success on the same invoice', async () => {
    const invoice = fieldInvoice('FA-POST', 'draft');
    invoices = [invoice];
    mockRpc
      .mockReturnValueOnce({ throwOnError: async () => { throw new Error('Posting request failed'); } })
      .mockReturnValueOnce({
        throwOnError: async () => {
          // Another tab returns the invoice to Unposted before the successful attempt reloads.
          invoices = [{ ...invoice, status: 'unposted', invoice_post_version: 'v2:FA-POST' }];
        },
      })
      .mockReturnValueOnce({
        throwOnError: async () => { invoices = [{ ...invoice, status: 'posted' }]; },
      });
    renderPanel(<FieldInvoicesUnpostedPanel />);

    await screen.findByRole('table');
    fireEvent.click(invoiceCheckbox(invoice.invoice_number));
    await confirmAction('Post 1 invoice…', 'Post 1 invoice');
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Posted 0/1 invoice(s). Failed: FA-POST:'));
    expect(invoiceCheckbox(invoice.invoice_number)).toBeChecked();

    await confirmAction('Post 1 invoice…', 'Post 1 invoice');
    expect(mockToast).toHaveBeenCalledWith('success', 'Posted 1 invoice(s)');
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    fireEvent.click(invoiceCheckbox(invoice.invoice_number));
    await confirmAction('Post 1 invoice…', 'Post 1 invoice');

    expect(mockRpc).toHaveBeenCalledTimes(3);
    const [, first] = mockRpc.mock.calls[0];
    const [, fresh] = mockRpc.mock.calls[2];
    expect(first.p_idempotency_key).toBeTruthy();
    expect(fresh.p_idempotency_key).toBeTruthy();
    expect(fresh.p_idempotency_key).not.toBe(first.p_idempotency_key);
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'post_invoice', {
      p_invoice_id: invoice.id,
      p_expected_version: invoice.invoice_post_version,
      p_idempotency_key: first.p_idempotency_key,
    });
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'post_invoice', mockRpc.mock.calls[0][1]);
    expect(mockRpc).toHaveBeenNthCalledWith(3, 'post_invoice', {
      p_invoice_id: invoice.id,
      p_expected_version: 'v2:FA-POST',
      p_idempotency_key: fresh.p_idempotency_key,
    });
  });

  it('reuses the unpost key after a lost reply and starts fresh after success on the same invoice', async () => {
    const invoice = fieldInvoice('FA-UNPOST', 'posted');
    invoices = [invoice];
    mockRpc
      .mockImplementationOnce(async () => { throw new Error('Connection closed before a reply arrived'); })
      // Another tab reposts the invoice before the successful retry reloads.
      .mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockImplementationOnce(async () => {
        invoices = [{ ...invoice, status: 'unposted' }];
        return { data: { success: true }, error: null };
      });
    renderPanel(<FieldInvoicesPostedPanel />);

    await confirmAction('Unpost All (1)', 'Unpost 1');
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Could not unpost. FA-UNPOST:'));
    await confirmAction('Unpost All (1)', 'Unpost 1');
    expect(mockToast).toHaveBeenCalledWith('success', 'Unposted 1 invoice(s) — returned to the Unposted list.');
    await confirmAction('Unpost All (1)', 'Unpost 1');

    expect(mockRpc).toHaveBeenCalledTimes(3);
    const [, first] = mockRpc.mock.calls[0];
    const [, fresh] = mockRpc.mock.calls[2];
    expect(first.p_idempotency_key).toBeTruthy();
    expect(fresh.p_idempotency_key).toBeTruthy();
    expect(fresh.p_idempotency_key).not.toBe(first.p_idempotency_key);
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'unpost_invoice', {
      p_invoice_id: invoice.id,
      p_performed_by: 'user-1',
      p_idempotency_key: first.p_idempotency_key,
    });
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'unpost_invoice', mockRpc.mock.calls[0][1]);
    expect(mockRpc).toHaveBeenNthCalledWith(3, 'unpost_invoice', {
      p_invoice_id: invoice.id,
      p_performed_by: 'user-1',
      p_idempotency_key: fresh.p_idempotency_key,
    });
  });

  it('keeps only failed batch-post rows selected and names each failure', async () => {
    const posted = fieldInvoice('FA-BATCH-OK', 'draft', 1005);
    const failedA = fieldInvoice('FA-BATCH-A', 'draft', 1);
    const failedB = fieldInvoice('FA-BATCH-B', 'draft', 3);
    invoices = [posted, failedA, failedB];
    mockRpc.mockImplementation((_name, args) => ({
      throwOnError: async () => {
        if (args.p_invoice_id !== posted.id) throw new Error('Posting request failed');
        invoices = [{ ...posted, status: 'posted' }, failedA, failedB];
      },
    }));
    renderPanel(<FieldInvoicesUnpostedPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Select All' }));
    await confirmAction('Post 3 invoices…', 'Post 3 invoices');

    expect(mockRpc.mock.calls.map(([name, args]) => [name, args.p_invoice_id])).toEqual([
      ['post_invoice', posted.id], ['post_invoice', failedA.id], ['post_invoice', failedB.id],
    ]);
    expect(new Set(mockRpc.mock.calls.map(([, args]) => args.p_idempotency_key)).size).toBe(3);
    expect(screen.queryByRole('row', { name: /FA-BATCH-OK/ })).not.toBeInTheDocument();
    expect(invoiceCheckbox(failedA.invoice_number)).toBeChecked();
    expect(invoiceCheckbox(failedB.invoice_number)).toBeChecked();
    const selection = screen.getByRole('toolbar', { name: '2 invoices selected' });
    expect(within(selection).getByRole('button', { name: 'Post 2 invoices…' })).toBeEnabled();
    expect(mockToast).toHaveBeenCalledWith(
      'error', 'Posted 1/3 invoice(s). Failed: FA-BATCH-A: Posting request failed | FA-BATCH-B: Posting request failed',
    );
  });

  it('shows exact odd-cent selection and footer totals in the Unposted panel', async () => {
    invoices = [
      fieldInvoice('FA-PENNY', 'draft', 1),
      fieldInvoice('FA-THREE', 'unposted', 3),
      fieldInvoice('FA-THOUSAND-FIVE', 'draft', 1005),
    ];
    renderPanel(<FieldInvoicesUnpostedPanel />);

    const footer = await screen.findByRole('row', { name: /Invoices Displayed: 3/ });
    expect(within(footer).getByRole('cell', { name: '$10.09' })).toBeInTheDocument();
    fireEvent.click(invoiceCheckbox('FA-PENNY'));
    fireEvent.click(invoiceCheckbox('FA-THREE'));
    const selection = screen.getByRole('toolbar', { name: '2 invoices selected' });
    expect(within(selection).getByTitle('Total of the selected invoices')).toHaveTextContent(/^\$0\.04$/);
    fireEvent.click(invoiceCheckbox('FA-THOUSAND-FIVE'));
    expect(within(selection).getByTitle('Total of the selected invoices')).toHaveTextContent(/^\$10\.09$/);
  });

  it('shows an exact odd-cent footer total in the Posted panel', async () => {
    invoices = [
      fieldInvoice('FA-PENNY', 'posted', 1),
      fieldInvoice('FA-THREE', 'overdue', 3),
      fieldInvoice('FA-THOUSAND-FIVE', 'paid', 1005),
    ];
    renderPanel(<FieldInvoicesPostedPanel />);

    const footer = await screen.findByRole('row', { name: /Invoices Displayed: 3/ });
    expect(within(footer).getByRole('cell', { name: '$10.09' })).toBeInTheDocument();
  });

  it('says in plain words that an invoice in Unpost All is not under the rep\'s own name', async () => {
    invoices = [fieldInvoice('FA-THEIRS', 'posted')];
    mockRpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'INVOICE_SCOPE_DENIED: a sales rep unposts only invoices under their own name' } });
    renderPanel(<FieldInvoicesPostedPanel />);
    await confirmAction('Unpost All (1)', 'Unpost 1');
    expect(mockToast).toHaveBeenCalledWith('error', 'Could not unpost. FA-THEIRS: You can only change or post invoices under your own name');
  });

  it('excludes paid rows from Unpost All and disables it when only paid rows remain', async () => {
    const paid = fieldInvoice('FA-PAID', 'paid');
    const unpaid = fieldInvoice('FA-UNPAID', 'posted');
    invoices = [paid, unpaid];
    mockRpc.mockImplementation(async () => {
      invoices = [paid, { ...unpaid, status: 'unposted' }];
      return { data: { success: true }, error: null };
    });
    renderPanel(<FieldInvoicesPostedPanel />);

    expect(await screen.findByRole('row', { name: /FA-PAID/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unpost All (1)' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Paid invoices are skipped\./)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Unpost 1' }));
    });
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('unpost_invoice', expect.objectContaining({ p_invoice_id: unpaid.id }));
    expect(screen.getByRole('row', { name: /FA-PAID/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unpost All' })).toBeDisabled();
  });

  it.each([
    { name: 'Unposted', Panel: FieldInvoicesUnpostedPanel, status: 'draft' },
    { name: 'Posted', Panel: FieldInvoicesPostedPanel, status: 'posted' },
    { name: 'combined list', Panel: FieldInvoicesListPanel, status: 'posted' },
  ] as const)('sends only one email on a double click in the $name panel', async ({ Panel, status }) => {
    const invoice = fieldInvoice('FA-EMAIL', status);
    invoices = [invoice];
    const send = Promise.withResolvers<Awaited<ReturnType<typeof mockSendEmail>>>();
    mockSendEmail.mockReturnValue(send.promise);
    renderPanel(<Panel />);

    const emailButton = await screen.findByRole('button', { name: 'Email FA-EMAIL' });
    // Deliver both clicks before React can commit the disabled state.
    act(() => {
      fireEvent.click(emailButton);
      fireEvent.click(emailButton);
    });
    await waitFor(() => expect(mockSendEmail).toHaveBeenCalled());
    expect(emailButton).toBeDisabled();
    await act(async () => { send.resolve({ success: true }); });

    expect(mockSendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: customer.email,
      resource_id: invoice.id,
      email_type: 'invoice',
    }));
    expect(mockToast).toHaveBeenCalledExactlyOnceWith('success', 'Emailed FA-EMAIL');
    expect(emailButton).toBeEnabled();
  });
});
