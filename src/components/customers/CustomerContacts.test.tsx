import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';
import CustomerContacts from './CustomerContacts';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  updateFilter: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  logActivity: vi.fn(),
  contacts: [] as Record<string, unknown>[],
}));

vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(),
  supabase: {
    from: () => ({ ...buildInMemoryQuery(mocks.contacts), insert: mocks.insert, update: mocks.update }),
    rpc: mocks.rpc,
  },
}));
vi.mock('../../lib/activityLogger', () => ({ logActivity: mocks.logActivity }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const savedContact = { id: 'contact-1', customer_id: 'customer-1', name: 'Pat Contact', is_primary: false };
const promotion = { p_customer_id: savedContact.customer_id, p_contact_id: savedContact.id };
const promotionSuccess = { data: { success: true, contact_id: savedContact.id }, error: null };

async function openPrimaryContact() {
  render(<CustomerContacts customerId={savedContact.customer_id} performedBy="user-1" />);
  await screen.findByText('No contacts yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Add Contact' }));
  const dialog = within(screen.getByRole('dialog', { name: /^Add\s*Contact$/ }));
  fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), { target: { value: savedContact.name } });
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Primary contact' }));
}

function saveContact() {
  fireEvent.click(screen.getByRole('button', { name: 'Save Contact' }));
}

describe('CustomerContacts primary contact save', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.contacts.length = 0;
    mocks.insert.mockReturnValue({ select: async () => {
      mocks.contacts.push(savedContact);
      return { data: [savedContact], error: null };
    } });
    const updateQuery = { eq: mocks.updateFilter, select: async () => ({ data: [savedContact], error: null }) };
    mocks.update.mockReturnValue(updateQuery);
    mocks.updateFilter.mockReturnValue(updateQuery);
    mocks.rpc.mockResolvedValue(promotionSuccess);
  });
  afterEach(cleanup);

  it('retries promotion on the already-saved contact without writing it again', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error('Connection dropped') });
    await openPrimaryContact();
    saveContact();
    expect(screen.getByRole('button', { name: 'Save Contact' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Contact saved, but making them primary failed: Connection dropped')));
    expect(await screen.findByText(savedContact.name)).toBeInTheDocument();
    const dialog = within(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ }));
    expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue(savedContact.name);
    expect(dialog.getByRole('checkbox', { name: 'Primary contact' })).toBeChecked();
    saveContact();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      customer_id: savedContact.customer_id, name: savedContact.name, is_primary: false,
    }));
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls).toEqual([
      ['set_primary_customer_contact', promotion],
      ['set_primary_customer_contact', promotion],
    ]);
    expect(mocks.logActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ event: 'contact_added' }));
    expect(mocks.toast).toHaveBeenCalledWith('success', 'Contact added');
  });

  it('saves edited details to the same row and leaves the primary flag to the promotion', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('Response lost'));
    mocks.rpc.mockRejectedValueOnce(new Error('Still offline'));
    await openPrimaryContact();
    saveContact();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Contact saved, but making them primary failed: Response lost')));
    const dialog = within(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Role' }), { target: { value: 'Manager' } });
    saveContact();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Contact saved, but making them primary failed: Still offline')));
    saveContact();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ role: 'Manager' }));
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('is_primary');
    expect(mocks.updateFilter.mock.calls).toEqual([['id', savedContact.id], ['customer_id', savedContact.customer_id]]);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.rpc).toHaveBeenLastCalledWith('set_primary_customer_contact', promotion);
  });

  it('keeps the non-primary guard when the user unchecks promotion after a lost response', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('Response lost'));
    mocks.update.mockReturnValue({ eq: mocks.updateFilter, select: async () => ({ data: [], error: null }) });
    mocks.updateFilter.mockReturnThis();
    await openPrimaryContact();
    saveContact();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Contact saved, but making them primary failed: Response lost')));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Primary contact' }));
    saveContact();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('no rows were affected')));
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.updateFilter.mock.calls).toEqual([
      ['id', savedContact.id], ['customer_id', savedContact.customer_id], ['is_primary', false],
    ]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: /^Edit\s*Contact$/ })).toBeInTheDocument();
  });

  it('stays in Add mode after an insert fails so Save can retry the insert', async () => {
    mocks.insert.mockReturnValueOnce({ select: async () => ({ data: null, error: new Error('Insert failed') }) });
    await openPrimaryContact();
    saveContact();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', 'Insert failed'));
    expect(screen.getByRole('dialog', { name: /^Add\s*Contact$/ })).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();
    saveContact();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.insert).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('set_primary_customer_contact', promotion);
  });
});
