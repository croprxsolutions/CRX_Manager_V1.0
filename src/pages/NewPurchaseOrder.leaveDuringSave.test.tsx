/**
 * NewPurchaseOrder.leaveDuringSave.test.tsx: leaving New PO once a save has been sent (#3900).
 * The other page tests mock useUnsavedChanges, so this file uses the real router, guard and dialogs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, Outlet, RouterProvider, createMemoryRouter } from 'react-router';

// Same module copy for the page's useNavigate and the guard's useBlocker.
vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockRpc, mockToast, mockAuth } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockAuth: { profile: null as { id: string; role: string; full_name: string } | null },
}));
const products = [
  { id: 'product-1', product_name: 'Test Herbicide', sku: 'TEST-1', vendor: 'Test Vendor', unit_size: 'Gallon' },
  { id: 'product-2', product_name: 'Second Herbicide', sku: 'TEST-2', vendor: 'Second Vendor', unit_size: 'Gallon' },
];

vi.mock('../lib/db', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'user-1' } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order', 'range']) chain[method] = () => chain;
      const result = Promise.resolve({ data: products, error: null, count: products.length });
      chain.then = result.then.bind(result);
      return chain;
    },
    rpc: mockRpc,
  },
  assertRpcResult: <T,>(data: T) => data,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: mockAuth.profile }) }));
vi.mock('../lib/costFields', () => ({
  PRODUCT_COLUMNS: 'id',
  withAdminCosts: async (_table: string, rows: unknown[]) => rows,
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import NewPurchaseOrder from './NewPurchaseOrder';

type Reply = { data: unknown; error: unknown };
const SAVED: Reply = { data: { po_id: 'po-1', po_number: 'PO-TEST-1' }, error: null };
const SUBMITTED: Reply = { data: { po_id: 'po-1', status: 'submitted' }, error: null };
const REFUSED: Reply = { data: null, error: { code: '42501', message: 'Denied' } };
const LOST: Reply = { data: null, error: new Error('Response lost') };

let calls: Array<{ name: string; args: Record<string, unknown>; reply: (value: Reply) => Promise<void> }>;

async function openForm() {
  const router = createMemoryRouter([{
    element: <><Link to="/elsewhere">Elsewhere</Link><Link to="/purchase-orders/new?product=product-2">Reorder second</Link><Outlet /></>,
    children: [
      { path: '/purchase-orders/new', element: <NewPurchaseOrder /> },
      { path: '/purchase-orders/:id', element: <p>Saved order page</p> },
      { path: '/purchase-orders', element: <p>Order list page</p> },
      { path: '/elsewhere', element: <p>Elsewhere page</p> },
    ],
  }], { initialEntries: ['/purchase-orders/new'] });
  render(<RouterProvider router={router} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Select Product' }));
  fireEvent.click(screen.getByRole('button', { name: /Test Herbicide/ }));
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } });
  await screen.findByDisplayValue('Test Vendor');
  return router;
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const leaveFor = (name: string) => fireEvent.click(screen.getByRole('link', { name }));
const prompt = () => screen.findByRole('alertdialog');
const choose = (name: string) => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
async function send(action: 'Save as Draft' | 'Save Draft' | 'Submit PO') {
  const before = calls.length;
  click(action);
  await waitFor(() => expect(calls).toHaveLength(before + 1));
  return calls[before];
}
function tabCloseWarns() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  mockAuth.profile = { id: 'user-1', role: 'sales_rep', full_name: 'Sales User' };
  mockRpc.mockImplementation((name: string, args: Record<string, unknown>) => new Promise((resolve) => {
    calls.push({ name, args, reply: async (value) => { await act(async () => { resolve(value); }); } });
  }));
});

describe('ordinary unsaved edits', () => {
  it('keep the usual warning, and either choice works', async () => {
    const router = await openForm();
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('Leave without saving?The changes you made on this page will be lost.');
    choose('Keep editing');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('spinbutton')).toHaveValue(5);

    leaveFor('Elsewhere');
    await prompt();
    choose('Discard changes');
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/elsewhere');
    expect(calls).toHaveLength(0);
  });
});

describe('a save that has been sent', () => {
  it.each([
    ['Save as Draft', /may still be saved\. Look for it in Purchase Orders/],
    ['Submit PO', /may still be saved and submitted\. Look for it in Purchase Orders/],
  ] as const)('%s: says the order can still be created, and never that it is discarded', async (action, words) => {
    await openForm();
    await send(action);
    leaveFor('Elsewhere');
    const dialog = await prompt();
    expect(dialog).toHaveTextContent('Leave while this is being sent?');
    expect(dialog).toHaveTextContent(words);
    expect(dialog).not.toHaveTextContent(/will be lost|discard|without saving/i);
    expect(tabCloseWarns()).toBe(true);
  });

  it('locks the form, so nothing new can be typed until the reply arrives', async () => {
    await openForm();
    const save = await send('Save as Draft');
    leaveFor('Elsewhere');
    await prompt();
    choose('Stay on this page');
    expect(screen.getByRole('spinbutton')).toBeDisabled();
    expect(screen.getByLabelText('Notes printed on the PO (optional)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save as Draft' })).toBeDisabled();
    await save.reply(REFUSED);
    fireEvent.change(screen.getByLabelText('Notes printed on the PO (optional)'), { target: { value: 'typed later' } });
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('The changes you made on this page will be lost.');
  });

  it('warns while only the submission of a saved draft is pending, naming the order', async () => {
    await openForm();
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(tabCloseWarns()).toBe(true);
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent(/PO-TEST-1 is saved, and its submission has already been sent/);
  });

  it('goes to the chosen page, sends nothing twice, and does not redirect when the reply arrives', async () => {
    const router = await openForm();
    const save = await send('Save as Draft');
    leaveFor('Elsewhere');
    await prompt();
    choose('Leave page');
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    await save.reply(SAVED);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Draft created'));
    expect(router.state.location.pathname).toBe('/elsewhere');
    expect(calls).toHaveLength(1);
  });

  it('opens the saved order as usual when staff chose to stay first', async () => {
    const router = await openForm();
    const save = await send('Save as Draft');
    leaveFor('Elsewhere');
    await prompt();
    choose('Stay on this page');
    await save.reply(SAVED);
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-1');
  });
});

describe('a save that finishes while the warning is open', () => {
  async function finishWithPromptOpen(action: 'Save as Draft' | 'Submit PO', ...replies: Reply[]) {
    const router = await openForm();
    await send(action);
    leaveFor('Elsewhere');
    await prompt();
    for (const [index, reply] of replies.entries()) {
      await waitFor(() => expect(calls).toHaveLength(index + 1));
      await calls[index].reply(reply);
    }
    return router;
  }

  it.each([
    ['Save as Draft', [SAVED], 'Purchase order savedPO-TEST-1 was saved as a draft.'],
    ['Submit PO', [SAVED, SUBMITTED], 'Purchase order submittedPO-TEST-1 was submitted.'],
  ] as const)('%s: waits for the choice instead of redirecting', async (action, replies, words) => {
    const router = await finishWithPromptOpen(action, ...replies);
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
    expect(await prompt()).toHaveTextContent(words);
    expect(tabCloseWarns()).toBe(false);
    choose('Leave page');
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/elsewhere');
    expect(calls).toHaveLength(replies.length);
  });

  it.each(['View order', 'Escape'])('%s opens the saved order', async (how) => {
    const router = await finishWithPromptOpen('Save as Draft', SAVED);
    await screen.findByText(/was saved as a draft/);
    if (how === 'Escape') fireEvent.keyDown(document, { key: 'Escape' });
    else choose(how);
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-1');
    expect(calls).toHaveLength(1);
  });

  it('a refused first save says no order was created and the entries are still here', async () => {
    await finishWithPromptOpen('Save as Draft', REFUSED);
    expect(await prompt()).toHaveTextContent('Leave without saving?The save was refused and no order was created. If you leave, what you entered will be lost.');
    choose('Keep editing');
    expect(screen.getByRole('spinbutton')).toHaveValue(5);
    expect(screen.getByRole('spinbutton')).toBeEnabled();
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('The changes you made on this page will be lost.');
  });

  it('a refused submission says the draft was saved', async () => {
    const router = await finishWithPromptOpen('Submit PO', SAVED, REFUSED);
    const dialog = await prompt();
    expect(dialog).toHaveTextContent('Submission refusedPO-TEST-1 was saved, but submitting it was refused. Check its status in Purchase Orders.');
    expect(dialog).not.toHaveTextContent(/lost|discard/i);
    choose('Stay on this page');
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
    expect(screen.getByRole('button', { name: 'Submit PO' })).toBeEnabled();
  });

  it('a refused change to a saved draft names the order and what would be lost', async () => {
    const router = await openForm();
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].reply(REFUSED);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } });
    const update = await send('Save Draft');
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('Your changes to PO-TEST-1 have already been sent.');
    await update.reply(REFUSED);
    expect(await prompt()).toHaveTextContent('Your changes to PO-TEST-1 were refused. If you leave, they will be lost.');
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
  });

  it('a lost first reply says the result is unknown; staying retries with the same key', async () => {
    await finishWithPromptOpen('Save as Draft', LOST);
    const dialog = await prompt();
    expect(dialog).toHaveTextContent('Leave before this is confirmed?We could not confirm whether this purchase order was saved. It may already be in Purchase Orders.');
    expect(dialog).not.toHaveTextContent(/will be lost|discard/i);
    expect(tabCloseWarns()).toBe(true);
    choose('Stay on this page');
    const retry = await send('Save as Draft');
    expect(retry.args).toEqual(calls[0].args);
  });

  it('a lost submission reply keeps warning although nothing is unsaved', async () => {
    const router = await finishWithPromptOpen('Submit PO', SAVED, LOST);
    expect(await prompt()).toHaveTextContent('PO-TEST-1 was saved, but we could not confirm its submission.');
    choose('Stay on this page');
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('we could not confirm its submission');
    choose('Leave page');
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/elsewhere');
  });

  it('does not offer a retry that the page no longer allows', async () => {
    await openForm();
    await (await send('Save as Draft')).reply(LOST);
    await (await send('Save as Draft')).reply(REFUSED);
    leaveFor('Elsewhere');
    const dialog = await prompt();
    expect(dialog).toHaveTextContent('Ask an admin to check');
    expect(dialog).not.toHaveTextContent(/retry/i);
  });
});

describe('another New PO link while a save is pending', () => {
  it('keeps the second reorder on screen when the first save finishes under a later warning', async () => {
    const router = await openForm();
    const save = await send('Save as Draft');
    leaveFor('Reorder second');
    await prompt();
    choose('Leave page');
    await waitFor(() => expect(router.state.location.search).toBe('?product=product-2'));
    leaveFor('Elsewhere');
    await prompt();
    await save.reply(SAVED);
    expect(await prompt()).toHaveTextContent('PO-TEST-1 was saved as a draft.');
    choose('Stay on this page');
    expect(router.state.location.search).toBe('?product=product-2');
    expect(screen.getByPlaceholderText('Enter or select vendor...')).toHaveValue('Second Vendor');
    expect(screen.getByRole('link', { name: 'View this order' })).toHaveAttribute('href', '/purchase-orders/po-1');
  });

  it('does not repeat an old result on the next order', async () => {
    const router = await openForm();
    const save = await send('Save as Draft');
    leaveFor('Reorder second');
    await prompt();
    await save.reply(SAVED);
    await screen.findByText(/was saved as a draft/);
    choose('Leave page');
    await waitFor(() => expect(router.state.location.search).toBe('?product=product-2'));
    await waitFor(() => expect(screen.getByPlaceholderText('Enter or select vendor...')).toHaveValue('Second Vendor'));
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('The changes you made on this page will be lost.');
  });
});
