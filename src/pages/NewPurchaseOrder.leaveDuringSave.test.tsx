/**
 * NewPurchaseOrder.leaveDuringSave.test.tsx: leaving New PO once a save has been sent (#3900).
 * The other page tests mock useUnsavedChanges, so this file uses the real router, guard and dialogs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, Outlet, RouterProvider, createBrowserRouter, createMemoryRouter } from 'react-router';

// Same module copy for the page's useNavigate and the guard's useBlocker.
vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockRpc, mockToast, mockAuth, mockCatalog } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockAuth: { profile: null as { id: string; role: string; full_name: string } | null },
  mockCatalog: { reply: null as Promise<unknown> | null },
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
      const result = mockCatalog.reply ?? Promise.resolve({ data: products, error: null, count: products.length });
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

// The layout's other parts load their own data and have their own tests.
vi.mock('../components/layout/Sidebar', () => ({ default: () => null }));
vi.mock('../components/layout/TopBar', () => ({ default: () => null }));
vi.mock('../components/layout/WorkspaceTabs', () => ({ default: () => null }));
vi.mock('../components/layout/MobileBottomNav', () => ({ default: () => null }));
vi.mock('../components/ui/OfflineBanner', () => ({ default: () => null }));
vi.mock('../components/ui/CommandPalette', () => ({ default: () => null }));
vi.mock('../components/ui/WhatsNewDialog', () => ({ default: () => null }));

import AppLayout from '../components/layout/AppLayout';
import NewPurchaseOrder from './NewPurchaseOrder';

type Reply = { data: unknown; error: unknown };
const SAVED: Reply = { data: { po_id: 'po-1', po_number: 'PO-TEST-1' }, error: null };
const SUBMITTED: Reply = { data: { po_id: 'po-1', status: 'submitted' }, error: null };
const REFUSED: Reply = { data: null, error: { code: '42501', message: 'Denied' } };
const LOST: Reply = { data: null, error: new Error('Response lost') };

let calls: Array<{ name: string; args: Record<string, unknown>; reply: (value: Reply) => Promise<void> }>;

const routes = () => [{
  element: <><Link to="/elsewhere">Elsewhere</Link><Link to="/purchase-orders/new?product=product-2">Reorder second</Link><Outlet /></>,
  children: [
    { path: '/purchase-orders/new', element: <NewPurchaseOrder /> },
    { path: '/purchase-orders/:id', element: <p>Saved order page</p> },
    { path: '/purchase-orders', element: <p>Order list page</p> },
    { path: '/elsewhere', element: <p>Elsewhere page</p> },
  ],
}];

async function fillForm() {
  fireEvent.click(await screen.findByRole('button', { name: 'Select Product' }));
  fireEvent.click(screen.getByRole('button', { name: /Test Herbicide/ }));
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } });
  await screen.findByDisplayValue('Test Vendor');
}
async function openForm() {
  const router = createMemoryRouter(routes(), { initialEntries: ['/purchase-orders/new'] });
  render(<RouterProvider router={router} />);
  await fillForm();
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
  mockCatalog.reply = null;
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

  // Accepted limit: with no warning on screen yet, the finished save opens its order, as it did before #3900.
  it('opens the saved order when the reply lands before the warning is drawn', async () => {
    const router = await openForm();
    const save = await send('Save as Draft');
    // One act: React draws nothing between the click and the reply.
    await act(async () => {
      screen.getByRole('link', { name: 'Elsewhere' }).click();
      await save.reply(SAVED);
    });
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-1');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });

  it('opens the saved order when staff choose to stay just as the reply lands', async () => {
    const router = await openForm();
    const save = await send('Save as Draft');
    leaveFor('Elsewhere');
    const stay = within(await prompt()).getByRole('button', { name: 'Stay on this page' });
    // One act: the result has arrived but is not drawn when the choice is made.
    await act(async () => {
      await save.reply(SAVED);
      stay.click();
    });
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-1');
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

  it('still shows the warning while the product list is loading again', async () => {
    const router = await openForm();
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].reply(LOST);
    // A role change reloads the product list. That load fails, and Retry is still waiting.
    mockCatalog.reply = Promise.resolve({ data: null, error: new Error('Offline'), count: null });
    mockAuth.profile = { id: 'user-1', role: 'admin', full_name: 'Admin User' };
    await act(async () => { await router.navigate('/purchase-orders/new?again=1', { replace: true }); });
    choose('Stay on this page');
    await screen.findByText(/Products could not be loaded/);
    mockCatalog.reply = new Promise(() => {});
    click('Retry');
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('PO-TEST-1 was saved, but we could not confirm its submission.');
    choose('Leave page');
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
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

/** Every action and result, with the exact words. "edited" and "saved" start from a draft that already exists. */
describe('what the warning says for each action and result', () => {
  const PENDING = 'Leave while this is being sent?';
  const UNKNOWN = 'Leave before this is confirmed?';
  const RETRY = ' Stay here to retry it with the same details. After you leave, check the list before entering it again.';
  const NEW_UNKNOWN = `We could not confirm whether this purchase order was saved. It may already be in Purchase Orders.${RETRY}`;
  const EDITS_UNKNOWN = `We could not confirm whether your changes to PO-TEST-1 were saved. Check the order in Purchase Orders.${RETRY}`;
  const NEW_NOT_SUBMITTED = `We could not confirm whether this purchase order was saved. It may already be in Purchase Orders. No submission was sent.${RETRY}`;
  const EDITS_NOT_SUBMITTED = `We could not confirm whether your changes to PO-TEST-1 were saved. Check the order in Purchase Orders. No submission was sent.${RETRY}`;
  const NEW_REFUSED = 'The save was refused and no order was created. If you leave, what you entered will be lost.';
  const EDITS_REFUSED = 'Your changes to PO-TEST-1 were refused. If you leave, they will be lost.';
  const SUBMIT_PENDING = 'PO-TEST-1 is saved, and its submission has already been sent. Leaving will not cancel it: the order may still be submitted. Check its status in Purchase Orders.';
  const SUBMIT_UNKNOWN = `PO-TEST-1 was saved, but we could not confirm its submission. It may already be submitted. Check its status in Purchase Orders.${RETRY}`;
  const SUBMIT_REFUSED = 'PO-TEST-1 was saved, but submitting it was refused. Check its status in Purchase Orders.';
  const DRAFT_DONE = 'PO-TEST-1 was saved as a draft. You can find it in Purchase Orders.';
  const SUBMIT_DONE = 'PO-TEST-1 was submitted. You can find it in Purchase Orders.';

  type Start = 'new' | 'saved' | 'edited';
  const rows: Array<[string, Start, 'Save as Draft' | 'Save Draft' | 'Submit PO', Reply[], string, string]> = [
    ['first draft, pending', 'new', 'Save as Draft', [], PENDING, 'This purchase order has already been sent. Leaving will not cancel it: it may still be saved. Look for it in Purchase Orders before entering it again.'],
    ['first draft, succeeded', 'new', 'Save as Draft', [SAVED], 'Purchase order saved', DRAFT_DONE],
    ['first draft, refused', 'new', 'Save as Draft', [REFUSED], 'Leave without saving?', NEW_REFUSED],
    ['first draft, reply lost', 'new', 'Save as Draft', [LOST], UNKNOWN, NEW_UNKNOWN],

    ['draft with edits, pending', 'edited', 'Save Draft', [], PENDING, 'Your changes to PO-TEST-1 have already been sent. Leaving will not cancel them: they may still be saved. Check the order in Purchase Orders.'],
    ['draft with edits, succeeded', 'edited', 'Save Draft', [SAVED], 'Purchase order saved', DRAFT_DONE],
    ['draft with edits, refused', 'edited', 'Save Draft', [REFUSED], 'Leave without saving?', EDITS_REFUSED],
    ['draft with edits, reply lost', 'edited', 'Save Draft', [LOST], UNKNOWN, EDITS_UNKNOWN],

    ['draft without edits, pending', 'saved', 'Save Draft', [], PENDING, 'PO-TEST-1 has already been sent to be saved again. Leaving will not cancel it. Check the order in Purchase Orders.'],
    ['draft without edits, succeeded', 'saved', 'Save Draft', [SAVED], 'Purchase order saved', DRAFT_DONE],
    ['draft without edits, refused', 'saved', 'Save Draft', [REFUSED], 'Save refused', 'Saving PO-TEST-1 again was refused. Check the order in Purchase Orders.'],
    ['draft without edits, reply lost', 'saved', 'Save Draft', [LOST], UNKNOWN, `We could not confirm whether PO-TEST-1 was saved again. Check the order in Purchase Orders.${RETRY}`],

    ['submit, pending', 'saved', 'Submit PO', [], PENDING, SUBMIT_PENDING],
    ['submit, succeeded', 'saved', 'Submit PO', [SUBMITTED], 'Purchase order submitted', SUBMIT_DONE],
    ['submit, refused', 'saved', 'Submit PO', [REFUSED], 'Submission refused', SUBMIT_REFUSED],
    ['submit, reply lost', 'saved', 'Submit PO', [LOST], UNKNOWN, SUBMIT_UNKNOWN],

    ['create and submit, create pending', 'new', 'Submit PO', [], PENDING, 'This purchase order has already been sent. Leaving will not cancel it: it may still be saved and submitted. Look for it in Purchase Orders before entering it again.'],
    ['create and submit, create refused', 'new', 'Submit PO', [REFUSED], 'Leave without saving?', NEW_REFUSED],
    ['create and submit, create reply lost', 'new', 'Submit PO', [LOST], UNKNOWN, NEW_NOT_SUBMITTED],
    ['create and submit, submission pending', 'new', 'Submit PO', [SAVED], PENDING, SUBMIT_PENDING],
    ['create and submit, succeeded', 'new', 'Submit PO', [SAVED, SUBMITTED], 'Purchase order submitted', SUBMIT_DONE],
    ['create and submit, submission refused', 'new', 'Submit PO', [SAVED, REFUSED], 'Submission refused', SUBMIT_REFUSED],
    ['create and submit, submission reply lost', 'new', 'Submit PO', [SAVED, LOST], UNKNOWN, SUBMIT_UNKNOWN],

    ['edits and submit, update pending', 'edited', 'Submit PO', [], PENDING, 'Your changes to PO-TEST-1 have already been sent. Leaving will not cancel them: they may still be saved and the order submitted. Check the order in Purchase Orders.'],
    ['edits and submit, update refused', 'edited', 'Submit PO', [REFUSED], 'Leave without saving?', EDITS_REFUSED],
    ['edits and submit, update reply lost', 'edited', 'Submit PO', [LOST], UNKNOWN, EDITS_NOT_SUBMITTED],
    ['edits and submit, submission pending', 'edited', 'Submit PO', [SAVED], PENDING, SUBMIT_PENDING],
    ['edits and submit, succeeded', 'edited', 'Submit PO', [SAVED, SUBMITTED], 'Purchase order submitted', SUBMIT_DONE],
    ['edits and submit, submission refused', 'edited', 'Submit PO', [SAVED, REFUSED], 'Submission refused', SUBMIT_REFUSED],
    ['edits and submit, submission reply lost', 'edited', 'Submit PO', [SAVED, LOST], UNKNOWN, SUBMIT_UNKNOWN],
  ];

  /** Opens the form in the given state. A saved draft stays on the form when its first submission is refused. */
  async function openAt(start: Start) {
    await openForm();
    if (start === 'new') return;
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].reply(REFUSED);
    if (start === 'edited') fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } });
  }
  async function answer(first: number, replies: Reply[]) {
    for (const [index, reply] of replies.entries()) {
      await waitFor(() => expect(calls).toHaveLength(first + index + 1));
      await calls[first + index].reply(reply);
    }
  }
  async function expectWords(title: string, message: string) {
    const dialog = await prompt();
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveAccessibleName(title));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(message);
    return dialog;
  }

  it.each(rows)('%s', async (_name, start, action, replies, title, message) => {
    await openAt(start);
    const first = calls.length;
    await send(action);
    leaveFor('Elsewhere');
    await answer(first, replies);
    await expectWords(title, message);
  });

  // The refusal arrives after the click but before the warning is drawn, so the warning has no result to show.
  const NOTHING_UNSAVED = 'There are no unsaved changes on this page. Check PO-TEST-1 in Purchase Orders for its current status.';
  it.each([
    ['create and submit', 'new', 'Submit PO', [SAVED], 'Leave this page?', NOTHING_UNSAVED],
    ['submit a saved draft', 'saved', 'Submit PO', [], 'Leave this page?', NOTHING_UNSAVED],
    ['draft without edits', 'saved', 'Save Draft', [], 'Leave this page?', NOTHING_UNSAVED],
    ['first draft', 'new', 'Save as Draft', [], 'Leave without saving?', 'The changes you made on this page will be lost.'],
    ['draft with edits', 'edited', 'Save Draft', [], 'Leave without saving?', 'The changes you made on this page will be lost.'],
  ] as const)('%s, refused just before the warning is drawn', async (_name, start, action, earlier, title, message) => {
    await openAt(start);
    const first = calls.length;
    await send(action);
    await answer(first, [...earlier]);
    await waitFor(() => expect(calls).toHaveLength(first + earlier.length + 1));
    await act(async () => {
      screen.getByRole('link', { name: 'Elsewhere' }).click();
      await calls[first + earlier.length].reply(REFUSED);
    });
    await expectWords(title, message);
    choose(title === 'Leave this page?' ? 'Leave page' : 'Discard changes');
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
  });

  // The refused form was replaced by the next reorder, so there is nothing left on screen to lose.
  it.each([
    ['first draft', 'new', 'Save as Draft', 'Save refused', 'The save was refused and no order was created.'],
    ['draft with edits', 'edited', 'Save Draft', 'Save refused', 'Your changes to PO-TEST-1 were refused. Check the order in Purchase Orders.'],
    ['draft without edits', 'saved', 'Save Draft', 'Save refused', 'Saving PO-TEST-1 again was refused. Check the order in Purchase Orders.'],
    ['submit', 'saved', 'Submit PO', 'Submission refused', SUBMIT_REFUSED],
  ] as const)('%s, refused after another reorder was opened', async (_name, start, action, title, message) => {
    await openAt(start);
    const first = calls.length;
    await send(action);
    leaveFor('Reorder second');
    await prompt();
    choose('Leave page');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    leaveFor('Elsewhere');
    await answer(first, [REFUSED]);
    await expectWords(title, message);
  });
});

describe('the "Check order status" link after a refused retry', () => {
  async function refuseRetry() {
    const router = await openForm();
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].reply(LOST);
    await (await send('Submit PO')).reply(REFUSED);
    return { router, link: await screen.findByRole('link', { name: 'Check order status' }) };
  }

  it('opens the order without asking first', async () => {
    const { router, link } = await refuseRetry();
    fireEvent.click(link);
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-1');
  });

  it.each([
    ['opened in a new tab', (link: HTMLElement) => fireEvent.click(link, { ctrlKey: true })],
    ['pressed but not clicked', (link: HTMLElement) => fireEvent.mouseDown(link)],
  ] as const)('%s: this page stays, and the next navigation still asks', async (_name, use) => {
    const { router, link } = await refuseRetry();
    // True means the browser keeps its own action, such as opening the tab. Stop jsdom from trying it.
    const kept = vi.fn();
    const stop = (event: Event) => { kept(event.defaultPrevented); event.preventDefault(); };
    window.addEventListener('click', stop);
    use(link);
    window.removeEventListener('click', stop);
    expect(kept.mock.calls.flat()).not.toContain(true);
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('we could not confirm its submission');
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
  });

  it('still asks when changes to the draft are on the form', async () => {
    const router = await openForm();
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].reply(REFUSED);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } });
    await (await send('Save Draft')).reply(LOST);
    await (await send('Save Draft')).reply(REFUSED);
    fireEvent.click(await screen.findByRole('link', { name: 'Check order status' }));
    expect(await prompt()).toHaveTextContent('We could not confirm whether your changes to PO-TEST-1 were saved.');
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
  });
});

describe('the notice when an earlier draft is refused after another reorder was opened', () => {
  it.each([
    ['submission', 'Submit PO', false, 'PO-TEST-1 was saved, but submitting it was refused. Check its status in Purchase Orders.'],
    ['save without edits', 'Save Draft', false, 'Saving PO-TEST-1 again was refused. Check the order in Purchase Orders.'],
    ['save with edits', 'Save Draft', true, 'Changes to PO-TEST-1 were refused. Check the existing draft.'],
  ] as const)('%s', async (_name, action, edited, words) => {
    const router = await openForm();
    await (await send('Submit PO')).reply(SAVED);
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].reply(REFUSED);
    if (edited) fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } });
    const write = await send(action);
    leaveFor('Reorder second');
    await prompt();
    choose('Leave page');
    await waitFor(() => expect(router.state.location.search).toBe('?product=product-2'));
    await write.reply(REFUSED);
    expect(await screen.findByRole('status')).toHaveTextContent(`${words} View this order`);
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

// The real shared layout, so this is the link staff press (#4419).
describe('the "Skip to main content" link', () => {
  let router: ReturnType<typeof createBrowserRouter>;
  afterEach(() => { router.dispose(); window.history.replaceState(null, '', '/'); });
  async function openInBrowser(how: 'from another page' | 'directly') {
    window.history.replaceState(null, '', how === 'directly' ? '/purchase-orders/new' : '/elsewhere');
    router = createBrowserRouter([{ element: <AppLayout />, children: routes() }]);
    render(<><a href="#section">Plain section link</a><RouterProvider router={router} /></>);
    if (how !== 'directly') await act(async () => { await router.navigate('/purchase-orders/new'); });
    await fillForm();
  }
  // Followed as a plain link, the press would reach the router a moment later.
  const skip = () => act(async () => {
    screen.getByRole('link', { name: 'Skip to main content' }).click();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  });
  function expectEntriesKept() {
    expect(screen.getByRole('main')).toHaveFocus();
    expect(router.state.location.hash).toBe('');
    expect(screen.getByRole('spinbutton')).toHaveValue(5);
    expect(screen.getByPlaceholderText('Enter or select vendor...')).toHaveValue('Test Vendor');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  }

  it.each([
    ['from another page', 'Save as Draft', [SAVED]],
    ['from another page', 'Submit PO', [SAVED, SUBMITTED]],
    ['directly', 'Save as Draft', [SAVED]],
    ['directly', 'Submit PO', [SAVED, SUBMITTED]],
  ] as const)('page opened %s: two presses keep the entries, and %s opens the order', async (how, action, replies) => {
    await openInBrowser(how);
    await skip();
    expectEntriesKept();
    await skip();
    expectEntriesKept();
    await send(action);
    for (const [index, reply] of replies.entries()) {
      await waitFor(() => expect(calls).toHaveLength(index + 1));
      await calls[index].reply(reply);
    }
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-1');
    expect(calls).toHaveLength(replies.length);
  });

  it('leaving afterwards still warns', async () => {
    await openInBrowser('from another page');
    await skip();
    expect(tabCloseWarns()).toBe(true);
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('The changes you made on this page will be lost.');
    choose('Keep editing');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('spinbutton')).toHaveValue(5);
  });

  it('pressed while a save is pending, the reply still opens the order', async () => {
    await openInBrowser('from another page');
    const save = await send('Save as Draft');
    await skip();
    expectEntriesKept();
    await save.reply(SAVED);
    expect(await screen.findByText('Saved order page')).toBeInTheDocument();
  });

  // Staff can still add a "#" by hand, and the router cannot hold that move, so no warning opens.
  it('a "#" added to the address while a save is pending keeps no result for a later warning', async () => {
    await openInBrowser('from another page');
    const save = await send('Save as Draft');
    await act(async () => {
      screen.getByRole('link', { name: 'Plain section link' }).click();
      await vi.waitFor(() => expect(router.state.location.hash).toBe('#section'));
      await save.reply(SAVED);
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/new');
    await fillForm();
    leaveFor('Elsewhere');
    expect(await prompt()).toHaveTextContent('The changes you made on this page will be lost.');
  });
});
