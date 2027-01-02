/**
 * JobDetail: who pays for a field that has no split saved on the job.
 * Contract: docs/plans/2026-12-29-job-field-payer-CONTRACT.md.
 *
 * Smith's job, Jones's field. The fake server answers the page's read of `fields` and the read of
 * `field_billing_defaults` it replaced from the same data, so on the code before this change the cases fail because
 * the wrong payer is saved, not because an answer is missing. Real billing: scripts/smoke/prove-job-field-payer-real-schema.mjs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { mockFrom, mockRpc, mockToast, unsaved, auth, stockPath, wpsNotice, stamped } = vi.hoisted(() => ({
  wpsNotice: vi.fn(), stamped: vi.fn(),
  mockFrom: vi.fn(), mockRpc: vi.fn(), mockToast: vi.fn(), unsaved: { dirty: false },
  // null: the page is told nothing about the job's stock, so the Field Setup comparison (last describe) stays off.
  stockPath: { path: null as 'at_completion' | 'batch' | 'unknown' | null },
  auth: { profile: { id: 'user-1', role: 'admin', full_name: 'Test Admin' }, role: 'admin' },
}));

vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  get FIELD_SOURCED_FROM_DB_READY() { return stockPath.path !== null; },
  loadJobStockPath: async () => (stockPath.path === 'unknown' ? { available: false, path: null } : { available: true, path: stockPath.path }),
  loadJobChemicalSources: async () => ({ available: true, sourcesByChemicalId: {} }),
  loadActiveJobSourceVendors: async () => ({ available: true, vendors: [] }),
}));
vi.mock('../lib/db', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'k', resetKey: vi.fn(), getKeyFor: (scope: string) => `k:${scope}`, resetKeyFor: vi.fn() }),
}));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: (dirty: boolean) => {
    unsaved.dirty = dirty;
    return { state: 'unblocked', reset: vi.fn(), proceed: vi.fn() };
  },
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/wpsNoticePdf', () => ({ generateWpsNoticePdf: wpsNotice }));
vi.mock('../lib/printStamp', () => ({ stampJobPrinted: stamped }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
// Loads late and reports its own errors; nothing here is about loader worksheets.
vi.mock('../components/jobs/LoaderWorksheetsPanel', () => ({ LoaderWorksheetsPanel: () => null }));
// The map cannot run here: its Add button hands the page the same selection the map does.
const NORTH_PICK = { field_id: 'north', field_name: 'North 40', customer_id: 'jones', customer_name: 'Jones Farm', crop: null as string | null, billable_acres: 40 };
/** What the map adds. */
let mapPick = NORTH_PICK;
vi.mock('../components/jobs/JobFieldPickerModal', () => ({
  default: ({ onAdd }: { onAdd: (rows: unknown[]) => void }) => (
    <button onClick={() => onAdd([mapPick])}>
      Map adds North 40
    </button>
  ),
}));

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JobDetail from './JobDetail';
import { splitProblem } from '../lib/jobFieldPayers';

type Split = { customer_id: string; split_pct: number; is_primary: boolean; payer?: { farm_name: string } };
type PayerRow = { id: string; customer_id: string | null; owner: { farm_name: string } | null; billing_defaults: Split[] | null };
type Answer = { data: PayerRow[] | null; error: { message: string } | null };
type SentShare = { field_id: string; filled_in?: boolean } & Split;

const FAILED: Answer = { data: null, error: { message: 'connection lost' } };
const pays = (customer_id: string, split_pct: number, is_primary = true): Split => ({ customer_id, split_pct, is_primary });
const HALF = [pays('smith', 50, false), pays('jones', 50)];
const north = (billing_defaults: Split[] | null = []): Answer => ({
  data: [{ id: 'north', customer_id: 'jones', owner: { farm_name: 'Jones Farm' }, billing_defaults }], error: null,
});
const NOT_READ = "We couldn't load the billing split for North 40. Your changes are still here. Try again before saving.";
const OWNER_NOTE = 'No billing split is set. If nothing changes before the job starts, it bills Jones Farm 100% for North 40.';

const jobField = (id: string, name: string, sort_order = 0) => (
  { id: `jf-${id}`, field_id: id, acres_to_treat: 40, sort_order, field: { field_name: name } });
const baseJob = {
  id: 'job-a', job_number: 'J-1001', job_date: '2026-03-01', customer_id: 'smith', applicator_id: null, status: 'scheduled',
  customer: { farm_name: 'Smith Farm' }, vehicle: null, quote: null, quote_section: null,
  job_fields: [jobField('north', 'North 40')], job_chemicals: [], job_field_shares: [] as SentShare[], applied_info: null as unknown,
};
const LISTED_FIELDS = [
  { id: 'north', field_name: 'North 40', customer_id: 'jones', is_active: true },
  { id: 'home', field_name: 'Home Place', customer_id: 'smith', is_active: true },
];

const LISTED_CUSTOMERS = [{ id: 'smith', farm_name: 'Smith Farm', assigned_tier: 1, is_active: true },
  { id: 'jones', farm_name: 'Jones Farm', assigned_tier: 2, is_active: true }];
const WEEDOUT_LINE = { id: 'chem-1', product_id: 'weed', product: { product_name: 'Weedout' }, rate_per_acre: 1, rate_unit: 'pt', quantity: 40, unit: 'pt', sort_order: 0 };
/** What a test adds to the page's own lists; null customers: that list fails to load. */
let moreFields: typeof LISTED_FIELDS = [];
const WEEDOUT = { id: 'weed', product_name: 'Weedout', product_form: 'liquid', inventory_unit: 'Gal', is_active: true };
let listedCustomers: (typeof LISTED_CUSTOMERS[number] & { account_number?: string })[] | null = LISTED_CUSTOMERS;

/** Every payer read the page made, old or new way, in order. `answer` decides each reply. */
let payerReads: string[][] = [];
let answer: (ids: string[], readNumber: number) => Answer | Promise<Answer> = () => north();
let job: Record<string, unknown> = baseJob;
let saveReply: { data: unknown; error: unknown };
/** Set, it holds every later load of the job open until it settles. */
let jobHeld: Promise<unknown> | null = null;

const METHODS = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'ilike', 'is', 'in', 'contains',
  'range', 'filter', 'not', 'or', 'match', 'order', 'limit', 'single', 'maybeSingle', 'returns', 'abortSignal'];
function chain(reply: () => unknown) {
  const self: Record<string, unknown> = {};
  for (const method of METHODS) self[method] = () => self;
  self.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(reply()).then(ok, bad);
  return self;
}
const rows = (data: unknown) => chain(() => ({ data, error: null }));

async function replyFor(ids: string[]): Promise<Answer> {
  payerReads.push(ids);
  return answer(ids, payerReads.length);
}
function fieldsTable() {
  const list = rows([...LISTED_FIELDS, ...moreFields]);
  list.select = (columns: unknown) => {
    if (!String(columns).includes('billing_defaults')) return list;
    let ids: string[] = [];
    // With the row count, as the server sends it: without one the paged reader asks again.
    const read = chain(async () => { const reply = await replyFor(ids); return { ...reply, count: reply.data?.length ?? null }; });
    read.in = (_column: string, wanted: string[]) => { ids = wanted; return read; };
    return read;
  };
  return list;
}
/** The read this change replaced: one row per payer, nothing for a field with no split. */
function oldPayerTable() {
  let ids: string[] = [];
  const read = chain(async () => {
    const { data, error } = await replyFor(ids);
    return { data: data?.flatMap((field) => (field.billing_defaults ?? []).map((share) => ({ field_id: field.id, ...share }))) ?? null, error };
  });
  read.in = (_column: string, wanted: string[]) => { ids = wanted; return read; };
  read.eq = (_column: string, wanted: string) => { ids = [wanted]; return read; };
  return read;
}

beforeEach(() => {
  vi.clearAllMocks();
  payerReads = [];
  answer = () => north();
  job = baseJob;
  jobHeld = null;
  mapPick = NORTH_PICK;
  moreFields = [];
  listedCustomers = LISTED_CUSTOMERS;
  stockPath.path = null;
  auth.role = 'admin';
  auth.profile = { ...auth.profile, role: 'admin' };
  saveReply = { data: { job_id: 'job-a' }, error: null };
  mockFrom.mockImplementation((table: string) => {
    if (table === 'jobs' || table === 'jobs_crew') {
      const query = chain(async () => { await jobHeld; return { data: job, error: null }; });
      // The crew page re-reads only these two to see that the job did not change under it.
      query.select = (columns: unknown) => (columns === 'id, updated_at' ? rows([{ id: 'job-a', updated_at: 'same' }]) : query);
      return query;
    }
    if (table === 'customers' || table === 'customers_crew') {
      return listedCustomers ? rows(listedCustomers) : chain(() => ({ data: null, error: { message: 'connection lost' } }));
    }
    if (table === 'fields') return fieldsTable();
    if (table === 'products' || table === 'products_crew') return rows([WEEDOUT]);
    if (table === 'field_billing_defaults') return oldPayerTable();
    return rows([]);
  });
  mockRpc.mockImplementation(async (name: string) => {
    if (name === 'job_edit_version') return { data: { core: 'c1', dispatches: [], rev: 'r1' }, error: null };
    if (name === 'save_job') return saveReply;
    if (name === 'get_job_page_payers') return { data: { started: job.status !== 'scheduled', fields: [], sprayed: [] }, error: null };
    return { data: name === 'start_job' ? { success: true } : [], error: null };
  });
});

async function openJob(overrides: Record<string, unknown> = {}, path = '/jobs/job-a') {
  job = { ...baseJob, ...overrides };
  const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { name: /J-1001|New Job/ });
  await settled();
}
/** Lets every answer already given reach the page. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn += 1) await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
};
// The payer message's own button: the acres boxes on the same page have a Try again too.
const payerRetry = () => within(screen.getByText(/couldn't load the billing split/).closest<HTMLElement>('[role="alert"]')!).queryByRole('button', { name: 'Try again' });
const pressPayerRetry = async () => { await act(async () => { fireEvent.click(payerRetry()!); }); };
const press = async (name: string | RegExp) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  await settled();
};
const save = () => press('Save Changes');
const sentJobs = () => mockRpc.mock.calls.filter(([name]) => name === 'save_job')
  .map(([, args]) => (args as { p_job_payload: { job_date: string; field_shares: SentShare[] } }).p_job_payload);
/** Who pays, without the mark that says the page filled it in: `marks` has that. */
const withoutMarks = (shares: SentShare[]) => shares.map(({ filled_in: _mark, ...share }) => share);
const saves = () => sentJobs().map((sent) => ({ ...sent, field_shares: withoutMarks(sent.field_shares) }));
/** What each save said of each row: "north jones filled in" or "north jones by hand". */
const marks = () => sentJobs().map((sent) => sent.field_shares.map((share) => `${share.field_id} ${share.customer_id} ${share.filled_in === true ? 'filled in' : share.filled_in === false ? 'by hand' : 'NO MARK'}`));
const setDate = (value: string) => fireEvent.change(screen.getByLabelText(/Job Date/), { target: { value } });
const percents = () => screen.queryAllByPlaceholderText('%').map((box) => (box as HTMLInputElement).value);
const payerNames = () => screen.queryAllByPlaceholderText('Select customer...').map((box) => (box as HTMLInputElement).value);
/** Picks a customer in the last payer box, from its own list. */
const pickLastPayer = async (name: string) => {
  const box = screen.getAllByPlaceholderText('Select customer...').at(-1)!;
  await act(async () => { fireEvent.focus(box); fireEvent.change(box, { target: { value: name } }); });
  await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByText(name)); });
};
const changeJobCustomer = (id: string) => act(async () => { fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: id } }); });
const errors = () => mockToast.mock.calls.filter(([kind]) => kind === 'error').map(([, text]) => text);
const jonesPaysAll = [{ field_id: 'north', customer_id: 'jones', split_pct: 100, is_primary: true }];
const halfEach = HALF.map((share) => ({ field_id: 'north', ...share }));
function held() {
  let reply: (a: Answer) => void = () => {};
  const promise = new Promise<Answer>((resolve) => { reply = resolve; });
  return { promise, reply: async (a: Answer) => { await act(async () => { reply(a); await promise; }); await settled(); } };
}

/** Adds what the map picked. */
const addNorth = async () => {
  if (!screen.queryByText('Map adds North 40')) await press('Select locations on map');
  await act(async () => { fireEvent.click(await screen.findByText('Map adds North 40')); });
  await settled();
};

describe('a job field with no saved split', () => {
  it("is paid by the field's owner, says so, and a date-only save sends the owner", async () => {
    await openJob();
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(percents()).toEqual(['100']);
    expect(screen.getByText(OWNER_NOTE)).toBeInTheDocument();
    expect(unsaved.dirty).toBe(false);
    setDate('2026-03-09');
    await save();
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toMatchObject({ job_date: '2026-03-09', field_shares: jonesPaysAll });
  });

  it("uses Field Setup's split when there is one, with no owner note", async () => {
    answer = () => north(HALF);
    await openJob();
    expect(percents()).toEqual(['50', '50']);
    expect(screen.queryByText(/No billing split/)).toBeNull();
    await save();
    expect(saves()[0].field_shares).toEqual(halfEach);
  });

  it('refuses the save after a failed read, and Try again keeps the typed date and saves the real split', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north(HALF));
    await openJob();
    expect(percents()).toEqual([]);
    expect(screen.getByText(NOT_READ)).toBeInTheDocument();
    expect(screen.queryByText('Add customer share')).toBeNull();
    setDate('2026-03-09');
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual([NOT_READ]);
    await pressPayerRetry();
    expect(screen.queryByText(NOT_READ)).toBeNull();
    await save();
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toMatchObject({ job_date: '2026-03-09', field_shares: halfEach });
  });

  it('keeps refusing while Try again keeps failing', async () => {
    answer = () => FAILED;
    await openJob();
    await pressPayerRetry();
    expect(screen.getByText(NOT_READ)).toBeInTheDocument();
    await save();
    expect(saves()).toEqual([]);
  });

  it.each<[string, Answer]>([
    ['the field is missing from the reply', { data: [], error: null }],
    ['the reply is not a list', { data: null, error: null }],
    ['the owner is missing', { data: [{ id: 'north', customer_id: null, owner: null, billing_defaults: [] }], error: null }],
    ['the split list is missing', north(null)],
    ['only part of the split came back', north([pays('smith', 50, false)])],
    ['the owner is only spaces', { data: [{ id: 'north', customer_id: ' ', owner: null, billing_defaults: [] }], error: null }],
    ['a payer is empty', north([pays('', 100)])],
    ['a payer is only spaces', north([pays('smith', 50, false), pays('  ', 50)])],
    ['a payer has more than 100%', north([pays('jones', 100.001)])],
    ['a payer is listed twice', north([pays('jones', 50), pays('jones', 50, false)])],
  ])('treats it as not read, never as no split, when %s', async (_why, reply) => {
    answer = () => reply;
    await openJob();
    expect(percents()).toEqual([]);
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toContain(NOT_READ);
  });

  it('makes no payer read and is never blocked when every field has a saved split', async () => {
    answer = () => FAILED;
    await openJob({ job_field_shares: halfEach });
    expect(screen.queryByText(NOT_READ)).toBeNull();
    await save();
    expect(saves()[0].field_shares).toEqual(halfEach);
    expect(payerReads).toEqual([]);
  });

  it.each([['completed', 'No payer is saved for North 40, on this job or in Field Setup, so the app does not know who pays. Pick the farm that owned the field when this job started. The invoice goes to that farm. If it is not in the list, make that customer active first.'],
    ['invoiced', 'No billing split is saved for North 40.']])('fills in no owner on a job that is %s', async (status, words) => {
    await openJob({ status });
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(percents()).toEqual([]);
  });

  it('says what a completed batch job bills by, instead of sending the office to Field Setup', async () => {
    stockPath.path = 'batch';
    await openJob({ status: 'completed' });
    expect(screen.getByText(/The bill goes by Field Setup's split on the day it was sprayed, or the farm that owned the field when the job started/)).toBeInTheDocument();
  });

  it('a closed tank job says where its weather is, an ordinary one shows its own', async () => {
    stockPath.path = 'batch';
    await openJob({ status: 'completed' });
    expect(screen.getByText('On a tank job the weather is recorded with each pass, in the list above.')).toBeInTheDocument();
    expect(screen.queryByText('Wind Speed')).toBeNull();
    cleanup();
    stockPath.path = 'at_completion';
    await openJob({ status: 'completed' });
    expect(screen.getByText('Wind Speed')).toBeInTheDocument();
  });

  it('prints a WPS notice copy for each farm with a field or a share on the job', async () => {
    answer = () => north([pays('smith', 50, false), pays('jones', 50)]);
    await openJob({ job_field_shares: HALF.map((share) => ({ field_id: 'north', ...share })),
      job_chemicals: [WEEDOUT_LINE] });
    fireEvent.click(screen.getByRole('button', { name: 'WPS Notice' }));
    await waitFor(() => expect(wpsNotice).toHaveBeenCalledWith(expect.objectContaining({
      farms: [{ farm_name: 'Smith Farm', fields: [expect.objectContaining({ field_name: 'North 40' })] },
        { farm_name: 'Jones Farm', fields: [expect.objectContaining({ field_name: 'North 40' })] }] })));
    const answerArrived = async (name: string) => {
      fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Did every WPS file arrive?' })).getByRole('button', { name }));
      await settled();
    };
    await answerArrived('Not all');
    expect(stamped).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'WPS Notice' }));
    await answerArrived('All 2 arrived');
    expect(stamped).toHaveBeenCalledTimes(1);
  });

  it('a WPS notice waits for every payer, so no farm is left without its copy', async () => {
    answer = () => FAILED;
    await openJob({ job_chemicals: [WEEDOUT_LINE] });
    fireEvent.click(screen.getByRole('button', { name: 'WPS Notice' }));
    await settled();
    expect(errors()).toContain('The billing split for North 40 is not loaded, so the WPS notice could miss a farm. Try again when it is.');
    expect(wpsNotice).not.toHaveBeenCalled();
  });

  it('the crew has no WPS Notice button: only the office can print it', async () => {
    auth.role = 'applicator';
    auth.profile = { ...auth.profile, role: 'applicator' };
    const serve = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => (table === 'job_chemicals_crew' ? rows([WEEDOUT_LINE]) : serve(table)));
    await openJob();
    expect(screen.getByRole('button', { name: 'Loader' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'WPS Notice' })).toBeNull();
  });

  it('the office prints for the farm that owned the field at the start and pays, and for the farm that owns it now', async () => {
    const other = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (name: string, args: unknown) => (name === 'get_job_page_payers'
      ? { data: { started: true, fields: [{ field_id: 'north', customer_id: 'smith', customer: { farm_name: 'Smith Farm', is_active: true } }], sprayed: [] }, error: null } : other(name, args)));
    await openJob({ status: 'in_progress', job_chemicals: [WEEDOUT_LINE] });
    fireEvent.click(screen.getByRole('button', { name: 'WPS Notice' }));
    await settled();
    expect(wpsNotice.mock.calls[0][0].farms.map((farm: { farm_name: string }) => farm.farm_name).sort()).toEqual(['Jones Farm', 'Smith Farm']);
  });

  const pagePayers = (answerOf: () => unknown) => {
    const other = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (name: string, args: unknown) => (name === 'get_job_page_payers' ? answerOf() : other(name, args)));
  };
  const printed = () => wpsNotice.mock.calls[0][0].farms.map((farm: { farm_name: string }) => farm.farm_name).sort();
  const oak = { field_id: 'north', customer_id: 'oak', customer: { farm_name: 'Oak Farm', is_active: false } };
  it.each([
    ['a closed job with no split: the farm that pays for what was sprayed, though the field was sold', 'completed', { fields: [oak], sprayed: [oak] }, () => north(), ['Jones Farm', 'Oak Farm']],
    ['the same with nothing on the spray record: the owner locked at the start', 'completed', { fields: [oak], sprayed: [] }, () => north(), ['Jones Farm', 'Oak Farm']],
    ['an open job whose field got a split after the spraying: the farm that pays for what was sprayed too', 'in_progress', { fields: [oak], sprayed: [oak] }, () => north([pays('smith', 100)]), ['Jones Farm', 'Oak Farm', 'Smith Farm']],
    ['an open job with a split and nothing sprayed: nobody more', 'in_progress', { fields: [oak], sprayed: [] }, () => north([pays('smith', 100)]), ['Jones Farm', 'Smith Farm']],
  ])('the WPS notice the office prints, for %s', async (_name, status, said, setup, farms) => {
    answer = setup;
    pagePayers(() => ({ data: { started: true, ...said }, error: null }));
    await openJob({ status, job_chemicals: [WEEDOUT_LINE] });
    await press('WPS Notice');
    expect(printed()).toEqual(farms);
  });

  it('the office prints no WPS notice when the server does not say who pays, or says the job has started meanwhile', async () => {
    answer = () => north();
    let said: unknown = { data: null, error: { message: 'connection lost' } };
    pagePayers(() => said);
    await openJob({ job_chemicals: [WEEDOUT_LINE] });
    await press('WPS Notice');
    expect(errors().at(-1)).toBe('The WPS notice was not printed: we could not check who pays for this job. Try again.');
    said = { data: { started: true, fields: [], sprayed: [] }, error: null };
    await press('WPS Notice');
    expect(errors().at(-1)).toBe('The WPS notice was not printed: this job was started or cancelled since this page read it. Reload the page, then print it.');
    expect(wpsNotice).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'WPS Notice' })).toBeEnabled();
  });

  it('a Field Setup split of three times 33.33% is shown and saved as a whole 100%, as the start writes it', async () => {
    answer = () => north([pays('smith', 33.33, false), pays('jones', 33.33), pays('oak', 33.33, false)]);
    await openJob({ job_field_shares: [{ field_id: 'north', ...pays('smith', 100), payer: { farm_name: 'Smith Farm' } }] });
    expect([...percents()].sort()).toEqual(['33.33', '33.33', '33.34']);
    expect(unsaved.dirty).toBe(false);
    await save();
    expect((saves()[0].field_shares as { customer_id: string; split_pct: number }[]).find((share) => share.customer_id === 'jones')?.split_pct).toBe(33.34);
  });

  it('a started job with that split does not say that Field Setup differs', async () => {
    stockPath.path = 'at_completion';
    answer = () => north([pays('smith', 33.33, false), pays('jones', 33.33), pays('oak', 33.33, false)]);
    await openJob({ status: 'in_progress', job_field_shares: [pays('smith', 33.33, false), pays('jones', 33.34), pays('oak', 33.33, false)].map((share) => ({ field_id: 'north', ...share })) });
    expect(screen.queryByText(/Field Setup now says/)).toBeNull();
  });

  it('while a WPS notice is being made, the job can be neither started nor completed', async () => {
    answer = () => north();
    let finish = () => {};
    wpsNotice.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await openJob({ job_chemicals: [WEEDOUT_LINE] });
    fireEvent.click(screen.getByRole('button', { name: 'WPS Notice' }));
    await settled();
    const held = () => ['Start Job', 'Complete Job'].map((name) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled);
    expect(held()).toEqual([true, true]);
    finish();
    await settled();
    expect(held()).toEqual([false, false]);
  });

  it('a WPS notice is never made out to a farm the page cannot name', async () => {
    answer = () => north();
    listedCustomers = LISTED_CUSTOMERS.filter((customer) => customer.id !== 'jones');
    pagePayers(() => ({ data: { started: true, fields: [], sprayed: [{ ...oak, customer: { farm_name: '', is_active: true } }] }, error: null }));
    await openJob({ status: 'in_progress', job_chemicals: [WEEDOUT_LINE] });
    await press('WPS Notice');
    expect(errors()).toContain('The WPS notice was not printed: this page does not show which farm to make it out to for North 40.');
    expect(wpsNotice).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'WPS Notice' })).toBeEnabled();
  });

  it('tells two fields with the same name apart', async () => {
    answer = () => FAILED;
    await openJob({ job_fields: [jobField('north', 'North 40'), jobField('home', 'North 40', 1)] });
    expect(screen.getByText(NOT_READ.replace('North 40', 'North 40 (stop 1), North 40 (stop 2)'))).toBeInTheDocument();
  });

  it('leaves the crew page as it was: names only', async () => {
    auth.role = 'applicator';
    auth.profile = { ...auth.profile, role: 'applicator' };
    await openJob();
    expect(screen.getByText('Customer Shares')).toBeInTheDocument();
    expect(screen.queryByText(/billing split/)).toBeNull();
    expect(percents()).toEqual([]);
    expect(payerReads).toEqual([]);
    expect(screen.getByPlaceholderText('Select field...')).toHaveValue('North 40');
  });
});

/** Each reply to "whom does the job take for a field?", in order; the last one repeats. */
const farm = (id: string, name: string, field_id = 'north') => ({ field_id, customer_id: id, customer: { farm_name: name, is_active: true } });
const reply = (started: boolean, ...fields: ReturnType<typeof farm>[]) => ({ data: { started, fields, sprayed: [] }, error: null });
const LOST = { data: null, error: { message: 'connection lost' } };
let farmReads = 0;
function farms(...replies: unknown[]) {
  const other = mockRpc.getMockImplementation()!;
  farmReads = 0;
  mockRpc.mockImplementation(async (name: string, args: unknown) => {
    if (name !== 'get_job_page_payers') return other(name, args);
    if ((args as { p_job_id: string }).p_job_id !== 'job-a') return { data: null, error: { code: 'P0001', message: 'JOB_NOT_FOUND: another job' } };
    farmReads += 1;
    return replies[Math.min(farmReads, replies.length) - 1];
  });
}
const JONES = farm('jones', 'Jones Farm');
const smithPaysAll = { job_field_shares: [{ field_id: 'north', ...pays('smith', 100), payer: { farm_name: 'Smith Farm' } }] };

const START_NOTE = /When the job starts, North 40 bills Field Setup's split, or its owner if there is none\. To have another farm pay for all of it, set that up in Field Setup\./;

describe('a planned job saved under one farm', () => {
  it('shows the owner of now with no unsaved change, says who a save will bill, and a save sends the owner', async () => {
    await openJob(smithPaysAll);
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(percents()).toEqual(['100']);
    expect(screen.getByText(OWNER_NOTE)).toBeInTheDocument();
    expect(unsaved.dirty).toBe(false);
    await save();
    expect(saves()[0].field_shares).toEqual(jonesPaysAll);
  });

  it('says nothing when that farm is the owner', async () => {
    await openJob({ job_field_shares: [{ ...jonesPaysAll[0], payer: { farm_name: 'Jones Farm' } }] });
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(screen.queryByText(/No billing split|When the job starts/)).toBeNull();
    expect(unsaved.dirty).toBe(false);
  });

  it("shows Field Setup's split where there is one", async () => {
    answer = () => north(HALF);
    await openJob(smithPaysAll);
    expect(percents()).toEqual(['50', '50']);
    expect(unsaved.dirty).toBe(false);
  });

  it('keeps what is saved on a started, a completed or a deleted job, and a split between farms', async () => {
    for (const overrides of [{ status: 'in_progress' }, { status: 'completed' }, { deleted_at: '2026-03-02T00:00:00Z' }]) {
      await openJob({ ...smithPaysAll, ...overrides });
      expect(payerNames()).toEqual(['Smith Farm']);
      cleanup();
    }
    await openJob({ job_field_shares: halfEach });
    expect(percents()).toEqual(['50', '50']);
  });

  it('blocks the save when it could not ask, and Try again puts the owner in with no unsaved change', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north());
    await openJob(smithPaysAll);
    expect(screen.getByText(NOT_READ)).toBeInTheDocument();
    await save();
    expect(saves()).toEqual([]);
    await pressPayerRetry();
    await settled();
    expect(screen.queryByText(NOT_READ)).toBeNull();
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(unsaved.dirty).toBe(false);
  });

  it('says that the start bills the owner when a farm is picked for the whole field, and blocks nothing', async () => {
    await openJob();
    await pickLastPayer('Smith Farm');
    expect(screen.getByText(START_NOTE)).toBeInTheDocument();
    // An empty row is not saved, so it is no second payer.
    fireEvent.click(screen.getByRole('button', { name: /Add customer share/ }));
    expect(screen.getByText(START_NOTE)).toBeInTheDocument();
    await save();
    expect(saves()[0].field_shares).toEqual([{ field_id: 'north', ...pays('smith', 100) }]);
  });

  it.each(['at_completion', 'batch'] as const)('says it too when a split is cut down to one farm by hand (%s)', async (path) => {
    stockPath.path = path;
    answer = () => north(HALF);
    await openJob();
    expect(screen.queryByText(START_NOTE)).toBeNull();
    await act(async () => { fireEvent.click(screen.getAllByTitle('Remove share')[1]); });
    fireEvent.change(screen.getByPlaceholderText('%'), { target: { value: '100' } });
    expect(screen.getByText(START_NOTE)).toBeInTheDocument();
  });

  it('keeps the saved owner without a word when Try again reads what the page load could not', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north());
    await openJob({ job_field_shares: [{ ...jonesPaysAll[0], payer: { farm_name: 'Jones Farm' } }],
      job_chemicals: [{ id: 'chem-1', product_id: 'weed', product: { product_name: 'Weedout' }, rate_per_acre: 1, rate_unit: 'pt', quantity: 40, unit: 'pt', sort_order: 0 }] });
    await press('WPS Notice');
    expect(errors().at(-1)).toBe('The billing split for North 40 is not loaded, so the WPS notice could miss a farm. Try again when it is.');
    expect(wpsNotice).not.toHaveBeenCalled();
    await pressPayerRetry();
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(screen.queryByText(/No billing split|When the job starts/)).toBeNull();
    expect(unsaved.dirty).toBe(false);
  });

  it('does not say it when the field is split between farms, or once the job is started', async () => {
    await openJob();
    await pickLastPayer('Smith Farm');
    fireEvent.change(screen.getByPlaceholderText('%'), { target: { value: '60' } });
    expect(screen.queryByText(START_NOTE)).toBeNull();
    cleanup();
    farms(reply(true, JONES));
    await openJob({ status: 'in_progress' });
    await pickLastPayer('Smith Farm');
    expect(screen.queryByText(START_NOTE)).toBeNull();
  });
});

describe('a started job after the field is sold to Smith', () => {
  // Field Setup has Smith as the owner now; the job was started while it was Jones's.
  const sold = (billing_defaults: Split[] = []): Answer => ({ data: [{ id: 'north', customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults }], error: null });

  it('fills in the locked owner where nothing is saved, and saves them', async () => {
    answer = () => sold();
    farms(reply(true, JONES));
    await openJob({ status: 'in_progress' });
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(screen.getByText('No billing split is saved for North 40. Saving this job will bill Jones Farm 100%. If another farm owned it when the job started, pick that farm.')).toBeInTheDocument();
    await save();
    expect(saves()[0].field_shares).toEqual(jonesPaysAll);
  });

  it('fills in the locked owner of a field that is put back, and the owner of now of one that is new to the job', async () => {
    moreFields = [{ id: 'east', field_name: 'East 80', customer_id: 'smith', is_active: true }];
    answer = (ids) => ({ data: ids.map((id) => ({ id, customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults: [] })), error: null });
    farms(reply(true, JONES));
    await openJob({ status: 'in_progress', job_fields: [] });
    await addNorth();
    expect(payerNames()).toEqual(['Jones Farm']);
    mapPick = { ...NORTH_PICK, field_id: 'east', field_name: 'East 80' };
    await addNorth();
    expect(payerNames()).toEqual(['Jones Farm', 'Smith Farm']);
  });

  it("still takes Field Setup's split first", async () => {
    answer = () => sold(HALF);
    farms(reply(true, JONES));
    await openJob({ status: 'in_progress' });
    expect(percents()).toEqual(['50', '50']);
  });

  it('blocks the save when the locked owner could not be read, never filling in the owner of now, and Try again reads it', async () => {
    answer = () => sold();
    farms(LOST, reply(true, JONES));
    await openJob({ status: 'in_progress' });
    expect(screen.getByText(NOT_READ)).toBeInTheDocument();
    expect(payerNames()).toEqual([]);
    await pressPayerRetry();
    await settled();
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(unsaved.dirty).toBe(false);
  });

  it('asks for no locked owner on a deleted job, and says nothing is unread', async () => {
    answer = () => sold();
    farms({ data: null, error: null });
    await openJob({ status: 'in_progress', deleted_at: '2026-03-02T00:00:00Z' });
    expect(farmReads).toBe(0);
    expect(screen.queryByText(/couldn't load the billing split/)).toBeNull();
  });

  it('does not take the answer of a job in another state than the page has', async () => {
    answer = () => sold();
    farms(reply(false, JONES));
    await openJob({ status: 'in_progress' });
    expect(screen.getByText(NOT_READ)).toBeInTheDocument();
  });
});

describe('what a save says of each payer: filled in by the page, or by hand', () => {
  it("the owner and Field Setup's split are filled in; a split saved on the job is not", async () => {
    await openJob();
    await save();
    cleanup();
    answer = () => north(HALF);
    await openJob();
    await save();
    cleanup();
    await openJob({ status: 'in_progress', job_field_shares: [{ field_id: 'north', ...pays('smith', 70) }, { field_id: 'north', ...pays('jones', 30, false) }] });
    await save();
    expect(marks()).toEqual([['north jones filled in'], ['north smith filled in', 'north jones filled in'], ['north smith by hand', 'north jones by hand']]);
  });

  it('one edit makes the whole field by hand: a percent, the main payer, or another customer; the other field stays filled in', async () => {
    answer = (ids) => ({ data: ids.map((id) => ({ id, customer_id: 'jones', owner: { farm_name: 'Jones Farm' }, billing_defaults: id === 'north' ? HALF : [] })), error: null });
    const two = { job_fields: [jobField('north', 'North 40'), jobField('home', 'Home Place', 1)] };
    const byHand = ['north smith by hand', 'north jones by hand', 'home jones filled in'];
    await openJob(two);
    fireEvent.change(screen.getAllByPlaceholderText('%')[0], { target: { value: '50.0' } });
    await save();
    cleanup();
    await openJob(two);
    await act(async () => { fireEvent.click(screen.getAllByRole('checkbox', { name: 'Primary' }).find((box) => !(box as HTMLInputElement).checked)!); });
    await save();
    expect(marks()).toEqual([byHand, byHand]);
    cleanup();
    answer = () => north();
    await openJob();
    await pickLastPayer('Smith Farm');
    await save();
    expect(marks()[2]).toEqual(['north smith by hand']);
  });

  it('a payer with a percent taken off makes what is left by hand; a line that never had one does not', async () => {
    answer = () => north(HALF);
    await openJob();
    await press('Add customer share');
    await pickLastPayer('Smith Farm');
    await act(async () => { fireEvent.click(screen.getAllByTitle('Remove share').at(-1)!); });
    await save();
    expect(marks()[0]).toEqual(['north smith filled in', 'north jones filled in']);
    await act(async () => { fireEvent.click(screen.getAllByTitle('Remove share')[0]); });
    fireEvent.change(screen.getByPlaceholderText('%'), { target: { value: '100' } });
    await save();
    expect(marks()[1]).toEqual(['north jones by hand']);
  });

  it('what Try again and the map bring in is filled in', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north(HALF));
    await openJob();
    await pressPayerRetry();
    await settled();
    await save();
    cleanup();
    answer = () => north();
    await openJob({ job_fields: [] });
    await addNorth();
    await save();
    expect(marks()).toEqual([['north smith filled in', 'north jones filled in'], ['north jones filled in']]);
  });

  it("Use the field's split asks for Field Setup, so it is filled in", async () => {
    stockPath.path = 'at_completion';
    answer = () => north(HALF);
    await openJob({ status: 'in_progress', job_field_shares: [{ field_id: 'north', ...pays('smith', 70) }, { field_id: 'north', ...pays('jones', 30, false) }] });
    await press("Use the field's split");
    await save();
    expect(marks()).toEqual([['north smith filled in', 'north jones filled in']]);
  });
});

describe('a completed ordinary job with no payer for a field', () => {
  const ASKS = /^No payer is saved for North 40, on this job or in Field Setup, so the app does not know who pays\./;
  const PICKED = 'This farm was picked by hand for North 40. You can change it until the job is invoiced.';
  const picks = () => mockRpc.mock.calls.filter(([name]) => name === 'pick_completed_job_payer').map(([, args]) => args as Record<string, unknown>);
  /** What the database answers: the fields that were picked, and to a pick. */
  function server(picked: string[], toPick: () => unknown = () => ({ data: { success: true }, error: null })) {
    const other = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (name: string, args: unknown) => {
      if (name === 'get_job_page_payers') return { data: { started: true, fields: [], sprayed: [], picked }, error: null };
      return name === 'pick_completed_job_payer' ? toPick() : other(name, args);
    });
  }
  beforeEach(() => { stockPath.path = 'at_completion'; });

  it('says so, suggests nobody, and saves the farm that the office picks', async () => {
    const picked: string[] = [];
    server(picked, () => {
      picked.push('north');
      job = { ...job, job_field_shares: [{ field_id: 'north', ...pays('smith', 100), payer: { farm_name: 'Smith Farm' } }] };
      return { data: { success: true }, error: null };
    });
    await openJob({ status: 'completed' });
    expect(screen.getByText(ASKS)).toBeInTheDocument();
    expect(screen.queryByText(/Check Field Setup before invoicing/)).toBeNull();
    expect(payerNames()).toEqual(['']);
    expect(screen.getByRole('button', { name: 'Save payer' })).toBeDisabled();
    await pickLastPayer('Smith Farm');
    await press('Save payer');
    expect(picks()).toEqual([{ p_job_id: 'job-a', p_field_id: 'north', p_customer_id: 'smith', p_idempotency_key: 'k:job-a:north:smith' }]);
    expect(mockToast).toHaveBeenCalledWith('success', 'Saved who pays for North 40.');
    expect(screen.queryByText(ASKS)).toBeNull();
    expect(screen.getByText(PICKED)).toBeInTheDocument();
  });

  it('a changed pick that is not saved holds Transfer to Invoice, and a Field Setup split since is said without contradiction', async () => {
    answer = () => north(HALF);
    server(['north']);
    await openJob({ status: 'completed', job_field_shares: [{ field_id: 'north', ...pays('jones', 100), payer: { farm_name: 'Jones Farm' } }] });
    expect(screen.getByText(PICKED)).toBeInTheDocument();
    expect(screen.getByText(/Field Setup now says .* This job keeps the farm picked below\./)).toBeInTheDocument();
    expect(screen.queryByText(/can't be changed here/)).toBeNull();
    await pickLastPayer('Smith Farm');
    await press('Transfer to Invoice');
    expect(mockToast).toHaveBeenLastCalledWith('warning', 'The farm picked for North 40 is not saved. Press Save payer first.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await pickLastPayer('Jones Farm');
    await press('Transfer to Invoice');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('a hand-made invoice for the same work is named on the page and in the question, and asked for again after a save', async () => {
    server(['north']);
    const other = mockRpc.getMockImplementation()!;
    const made = { invoice_id: 'hand-1', invoice_number: 'INV-HAND', invoice_date: '2027-01-02', status: 'draft' };
    mockRpc.mockImplementation(async (name: string, args: unknown) => (name === 'get_hand_made_bills_for_job' ? { data: [made], error: null } : other(name, args)));
    const asked = () => mockRpc.mock.calls.filter(([name]) => name === 'get_hand_made_bills_for_job').map(([, args]) => args);
    await openJob({ status: 'completed', job_field_shares: [{ field_id: 'north', ...pays('jones', 100), payer: { farm_name: 'Jones Farm' } }] });
    expect(screen.getByText(/INV-HAND/)).toBeInTheDocument();
    expect(asked()).toEqual([{ p_job_id: 'job-a' }]);
    await press('Transfer to Invoice');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('INV-HAND');
    expect(asked()).toHaveLength(2);
    await press('Cancel');
    await pickLastPayer('Smith Farm');
    await press('Save payer');
    expect(asked()).toHaveLength(3);
  });

  it('says when it could not read whether the farm was picked there, and Try again brings the box', async () => {
    server(['north']);
    const good = mockRpc.getMockImplementation()!;
    let down = true;
    mockRpc.mockImplementation(async (name: string, args: unknown) => (name === 'get_job_page_payers' && down ? { data: null, error: { message: 'connection lost' } } : good(name, args)));
    await openJob({ status: 'completed', job_field_shares: [{ field_id: 'north', ...pays('jones', 100), payer: { farm_name: 'Jones Farm' } }] });
    const words = screen.getByText("We couldn't check whether this farm can still be changed here.");
    expect(screen.queryByText(PICKED)).toBeNull();
    down = false;
    await act(async () => { fireEvent.click(within(words.closest<HTMLElement>('[role="alert"]')!).getByRole('button', { name: 'Try again' })); });
    await settled();
    expect(screen.getByText(PICKED)).toBeInTheDocument();
  });

  it('a refused pick says why, and keeps the farm in the box', async () => {
    server([], () => ({ data: null, error: { message: 'JOB_PAYER_PICK_REFUSED: Nothing was saved. This field has a payer by now, on the job or in Field Setup. Reload the page to see it.', code: 'P0001' } }));
    await openJob({ status: 'completed' });
    await pickLastPayer('Smith Farm');
    await press('Save payer');
    expect(errors()).toEqual(['Nothing was saved. This field has a payer by now, on the job or in Field Setup. Reload the page to see it.']);
    expect(payerNames()).toEqual(['Smith Farm']);
    expect(screen.getByRole('button', { name: 'Save payer' })).toBeEnabled();
  });

  it('is not offered where Field Setup has a split, or could not be read', async () => {
    server([]);
    answer = () => north(HALF);
    await openJob({ status: 'completed' });
    expect(percents()).toEqual(['50', '50']);
    expect(screen.queryByRole('button', { name: 'Save payer' })).toBeNull();
    cleanup();
    answer = () => FAILED;
    await openJob({ status: 'completed' });
    expect(screen.getByText('Not loaded from Field Setup')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save payer' })).toBeNull();
  });

  it('is not offered for a split saved otherwise, on a started, an invoiced or a tank job, or to the crew', async () => {
    server([]);
    const offered = () => screen.queryByRole('button', { name: 'Save payer' }) !== null;
    const seen: boolean[] = [];
    const look = async (overrides: Record<string, unknown>) => { await openJob(overrides); seen.push(offered()); cleanup(); };
    await look({ status: 'completed', job_field_shares: [{ field_id: 'north', ...pays('smith', 100) }] });
    await look({ status: 'in_progress' });
    await look({ status: 'invoiced' });
    stockPath.path = 'batch';
    await look({ status: 'completed' });
    stockPath.path = 'at_completion';
    auth.role = 'applicator';
    auth.profile = { ...auth.profile, role: 'applicator' };
    await look({ status: 'completed' });
    expect(seen).toEqual([false, false, false, false, false]);
  });
});

describe('what counts as changed after Try again', () => {
  it('Start while Try again is reading: the reload answers, and the late reply changes nothing', async () => {
    const retry = held();
    answer = (_ids, n) => (n === 1 ? FAILED : n === 2 ? retry.promise : north(HALF));
    await openJob();
    await pressPayerRetry();
    await settled();
    expect(screen.getByText('Loading billing information…')).toBeInTheDocument();
    await press('Start Job');
    expect(mockRpc).toHaveBeenCalledWith('start_job', expect.anything());
    expect(percents()).toEqual(['50', '50']);
    await retry.reply(north());
    expect(percents()).toEqual(['50', '50']);
    expect(screen.queryByText(NOT_READ)).toBeNull();
    expect(unsaved.dirty).toBe(false);
  });

  it('leaves an untouched page untouched, so Start is not refused', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north());
    await openJob();
    await pressPayerRetry();
    expect(percents()).toEqual(['100']);
    expect(unsaved.dirty).toBe(false);
    await press('Start Job');
    expect(mockRpc).toHaveBeenCalledWith('start_job', expect.anything());
  });

  it('keeps every typed edit counted, so Start still asks for a save', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north());
    await openJob({
      job_fields: [jobField('home', 'Home Place'), jobField('north', 'North 40', 1)],
      job_field_shares: [{ field_id: 'home', ...pays('smith', 60) }, { field_id: 'home', ...pays('jones', 40, false) }],
    });
    fireEvent.change(screen.getAllByPlaceholderText('%')[0], { target: { value: '70' } });
    await pressPayerRetry();
    expect(percents()).toEqual(['70', '40', '100']);
    expect(unsaved.dirty).toBe(true);
    await press('Start Job');
    expect(mockRpc).not.toHaveBeenCalledWith('start_job', expect.anything());
    expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/unsaved changes/));
  });
});

describe('adding, removing and replacing a field', () => {
  const EMPTY = { job_fields: [] };

  it('refuses the save when the added field could not be read, then Try again works', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north(HALF));
    await openJob(EMPTY);
    await addNorth();
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual([NOT_READ]);
    await pressPayerRetry();
    await save();
    expect(saves()[0].field_shares).toEqual(halfEach);
  });

  it("never falls back to the job's customer for a field the page's own list does not have yet", async () => {
    LISTED_FIELDS.shift();
    try {
      await openJob(EMPTY);
      await addNorth();
      expect(payerNames()).toEqual(['Jones Farm']);
      await save();
      expect(saves()[0].field_shares).toEqual(jonesPaysAll);
    } finally {
      LISTED_FIELDS.unshift({ id: 'north', field_name: 'North 40', customer_id: 'jones', is_active: true });
    }
  });

  it('asks to wait while the read is running', async () => {
    const reading = held();
    answer = () => reading.promise;
    await openJob(EMPTY);
    await addNorth();
    await save();
    expect(errors()).toEqual(['Loading billing information for North 40. Please wait before saving.']);
    await reading.reply(north());
    await save();
    expect(saves()[0].field_shares).toEqual(jonesPaysAll);
  });

  it.each([['old first', true, FAILED, north(HALF)], ['new first', false, FAILED, north(HALF)],
    ['old first', true, north(), FAILED], ['new first', false, north(), FAILED]] as const)(
    'counts only the current read after removing and adding again (%s, %#)', async (_order, oldFirst, oldReply, newReply) => {
      const [first, second] = [held(), held()];
      answer = (_ids, n) => (n === 1 ? first.promise : second.promise);
      await openJob(EMPTY);
      await addNorth();
      await press('Remove field');
      await addNorth();
      expect(payerReads).toHaveLength(2);
      if (oldFirst) {
        await first.reply(oldReply);
        // The old reply neither fills in a payer nor ends the newer wait.
        expect(screen.getByText('Loading billing information…')).toBeInTheDocument();
        expect(percents()).toEqual([]);
        await second.reply(newReply);
      } else {
        await second.reply(newReply);
        await first.reply(oldReply);
      }
      expect(percents()).toEqual(newReply.error ? [] : ['50', '50']);
      expect(screen.queryAllByText(NOT_READ)).toHaveLength(newReply.error ? 1 : 0);
    });

  it('drops a late reply after the field is removed or the customer is changed', async () => {
    const reading = held();
    answer = () => reading.promise;
    await openJob(EMPTY);
    await addNorth();
    await changeJobCustomer('jones');
    expect(screen.queryByText('Customer Shares')).toBeNull();
    await reading.reply(north());
    await save();
    expect(saves()[0].field_shares).toEqual([]);
  });

  it('offers no Try again while a save or Start is running, and a reload replaces an older failure', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north(HALF));
    let started: (v: unknown) => void = () => {};
    const rpc = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((name: string) => (name === 'start_job' ? new Promise((resolve) => { started = resolve; }) : rpc(name)));
    await openJob();
    await press('Start Job');
    expect(screen.getByText(NOT_READ)).toBeInTheDocument();
    expect(payerRetry()).toBeNull();
    await act(async () => { started({ data: { success: true }, error: null }); });
    await waitFor(() => expect(screen.queryByText(NOT_READ)).toBeNull());
    expect(percents()).toEqual(['50', '50']);
  });

  it('keeps a saved split, and a typed one, when the same field is picked again', async () => {
    await openJob({
      job_fields: [jobField('home', 'Home Place')],
      job_field_shares: [{ field_id: 'home', ...pays('smith', 60) }, { field_id: 'home', ...pays('jones', 40, false) }],
    });
    const [first, second] = screen.getAllByPlaceholderText('%');
    fireEvent.change(first, { target: { value: '70' } });
    fireEvent.change(second, { target: { value: '30' } });
    const picker = screen.getByPlaceholderText('Select field...');
    await act(async () => { fireEvent.focus(picker); });
    await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByText('Home Place')); });
    expect(percents()).toEqual(['70', '30']);
    await save();
    expect(saves()[0].field_shares.map((share) => share.split_pct)).toEqual([70, 30]);
  });

  it('starts a removed field again from Field Setup, never empty', async () => {
    answer = () => north(HALF);
    await openJob({ job_field_shares: [{ field_id: 'north', ...pays('smith', 100) }] });
    await press('Remove field');
    await addNorth();
    await save();
    expect(saves()[0].field_shares).toEqual(halfEach);
  });
});

describe('the rows a save really sends', () => {
  const noPercent = 'North 40 has a customer with no percent. Enter a percent above 0, or remove that share.';
  const noCustomer = 'North 40 has a percent with no customer. Pick the customer, or remove that share.';
  /** Started: one farm saved for a whole field stands then. */
  const smithPaysAll = { status: 'in_progress', job_field_shares: [{ field_id: 'north', ...pays('smith', 100) }] };

  it('refuses a percentage with no customer, and says a customer is needed', async () => {
    await openJob(smithPaysAll);
    await press('Remove share');
    await press('Add customer share');
    fireEvent.change(screen.getByPlaceholderText('%'), { target: { value: '100' } });
    expect(screen.getByText('Total: 100.0% — needs a customer')).toBeInTheDocument();
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual([noCustomer]);
  });

  it.each(['110', '100'])('refuses a negative percentage with no customer beside Smith %s', async (smith) => {
    await openJob(smithPaysAll);
    fireEvent.change(screen.getByPlaceholderText('%'), { target: { value: smith } });
    await press('Add customer share');
    fireEvent.change(screen.getAllByPlaceholderText('%')[1], { target: { value: '-10' } });
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual([noCustomer]);
  });

  it.each(['', '0', '-10'])('refuses a customer whose percent is "%s", even beside a whole split', async (value) => {
    await openJob(smithPaysAll);
    await press('Add customer share');
    await pickLastPayer('Jones Farm');
    fireEvent.change(screen.getAllByPlaceholderText('%')[1], { target: { value } });
    expect(payerNames()).toEqual(['Smith Farm', 'Jones Farm']);
    expect(screen.getByText(/^Total: .* — a customer needs a percent$/)).toBeInTheDocument();
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual([noPercent]);
  });

  it('still saves with a wholly empty row left from Add customer share', async () => {
    await openJob(smithPaysAll);
    await press('Add customer share');
    expect(screen.getByText('Total: 100.0%')).toBeInTheDocument();
    await save();
    expect(errors()).toEqual([]);
    expect(saves()[0].field_shares).toEqual(smithPaysAll.job_field_shares);
  });

  it('refuses the same customer twice on one field, even when the rows total 100', async () => {
    await openJob(smithPaysAll);
    await press('Add customer share');
    await pickLastPayer('Smith Farm');
    const [first, second] = screen.getAllByPlaceholderText('%');
    fireEvent.change(first, { target: { value: '50' } });
    fireEvent.change(second, { target: { value: '50' } });
    expect(screen.getByText('Total: 100.0% — a customer is listed twice')).toBeInTheDocument();
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual(['North 40 lists the same customer twice. Put their whole percent on one row, and remove the other.']);
  });

  it('names the total when that is what is wrong', async () => {
    await openJob(smithPaysAll);
    fireEvent.change(screen.getByPlaceholderText('%'), { target: { value: '90' } });
    expect(screen.getByText('Total: 90.0% — must equal 100%')).toBeInTheDocument();
    await save();
    expect(errors()).toEqual(['The customer shares for North 40 must total 100%.']);
  });

  it('saves with no split when every payer was removed, and the page then fills it in from Field Setup', async () => {
    answer = () => north(HALF);
    await openJob(smithPaysAll);
    await press('Remove share');
    job = { ...job, job_field_shares: [] };
    await save();
    expect(saves()[0].field_shares).toEqual([]);
    await waitFor(() => expect(percents()).toEqual(['50', '50']));
  });

  it('keeps the owner note through Primary and Add customer share, and drops it once the row is edited', async () => {
    await openJob();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Primary' }));
    expect(screen.getByText(OWNER_NOTE)).toBeInTheDocument();
    await press('Add customer share');
    expect(screen.getByText(OWNER_NOTE)).toBeInTheDocument();
    fireEvent.change(screen.getAllByPlaceholderText('%')[0], { target: { value: '100.0' } });
    expect(screen.queryByText(OWNER_NOTE)).toBeNull();
  });

  it('drops the owner note when another customer is picked', async () => {
    await openJob();
    await pickLastPayer('Smith Farm');
    expect(screen.queryByText(OWNER_NOTE)).toBeNull();
  });

  it('promises no bill while it is not known whether this is a batch job', async () => {
    stockPath.path = 'unknown';
    await openJob();
    expect(screen.getByText('No billing split is set for North 40.')).toBeInTheDocument();
    expect(screen.queryByText(/will bill|batch job bills/)).toBeNull();
  });

  it("shows a payer the page's customer list does not have by the name its read gave, and leaving the box keeps them", async () => {
    answer = () => north([{ ...pays('new', 100), payer: { farm_name: 'New Farm' } }]);
    await openJob();
    expect(payerNames()).toEqual(['New Farm']);
    const box = screen.getByPlaceholderText('Select customer...');
    fireEvent.focus(box);
    fireEvent.blur(box);
    expect(payerNames()).toEqual(['New Farm']);
    expect(unsaved.dirty).toBe(false);
    await save();
    expect(saves()[0].field_shares).toEqual([{ field_id: 'north', ...pays('new', 100) }]);
  });

  it('does not promise the owner the bill on a batch job', async () => {
    stockPath.path = 'batch';
    await openJob();
    expect(payerNames()).toEqual(['Jones Farm']);
    expect(screen.getByText("No billing split is set for North 40. A batch job bills Field Setup's split on the day it is sprayed, or Jones Farm 100% if there is none.")).toBeInTheDocument();
    expect(screen.queryByText(OWNER_NOTE)).toBeNull();
  });
});

describe('adding up to 100%', () => {
  const of = (...percents: string[]) => percents.map((split_pct, i) => ({ field_id: 'north', customer_id: `c${i}`, split_pct, is_primary: i === 0 }));
  it('goes by the same rounding as the database: 100.00 after hundredths', () => {
    expect(splitProblem(of('100'))).toBeNull();
    expect(splitProblem(of('33.33', '33.33', '33.34'))).toBeNull();
    expect(splitProblem(of('33.333333', '33.333333', '33.333333'))).toBeNull();
    expect(splitProblem(of('99.996'))).toBeNull();
    expect(splitProblem(of('99.994'))).toBe('not 100');
    expect(splitProblem(of('60', '40.006'))).toBe('not 100');
  });
});

describe("Field Setup's split is no longer the one on the job", () => {
  const LINE = 'Field Setup now says Smith Farm 25%, Jones Farm 75%.';
  const now = (smith = 25): Split[] => [{ ...pays('smith', smith, false), payer: { farm_name: 'Smith Farm' } },
    { ...pays('jones', 100 - smith), payer: { farm_name: 'Jones Farm' } }];
  const saved = [{ field_id: 'north', ...pays('smith', 60, false) }, { field_id: 'north', ...pays('jones', 40) }];
  const useIt = () => screen.queryByRole('button', { name: "Use the field's split" });
  beforeEach(() => { stockPath.path = 'at_completion'; answer = () => north(now()); });

  it('says so, and the button is an unsaved edit of that field only', async () => {
    const home = [{ field_id: 'home', ...pays('smith', 100) }];
    answer = () => ({ data: [...north(now()).data!, { id: 'home', customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults: [pays('jones', 100)] }], error: null });
    await openJob({ status: 'in_progress', job_fields: [jobField('home', 'Home Place'), jobField('north', 'North 40', 1)], job_field_shares: [...home, ...saved] });
    expect(screen.getByText(LINE)).toBeInTheDocument();
    expect(unsaved.dirty).toBe(false);
    setDate('2026-03-09');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: "Use the field's split" })[1]); });
    expect(percents()).toEqual(['100', '25', '75']);
    expect(screen.queryByText(LINE)).toBeNull();
    expect(saves()).toEqual([]);
    await save();
    expect(saves()[0].job_date).toBe('2026-03-09');
    expect(saves()[0].field_shares).toEqual([...home, { field_id: 'north', ...pays('smith', 25, false) }, { field_id: 'north', ...pays('jones', 75) }]);
  });

  it('counts the button alone as a change, and keeps the saved split when it is typed back', async () => {
    await openJob({ job_field_shares: saved });
    await press("Use the field's split");
    expect(unsaved.dirty).toBe(true);
    const [smith, jones] = screen.getAllByPlaceholderText('%');
    fireEvent.change(smith, { target: { value: '60' } });
    fireEvent.change(jones, { target: { value: '40' } });
    expect(screen.getByText(LINE)).toBeInTheDocument();
    await save();
    expect(saves()[0].field_shares).toEqual(saved);
  });

  it.each<[string, Split[], SentShare[]]>([
    ['only Primary differs', now(), [{ field_id: 'north', ...pays('jones', 75, false) }, { field_id: 'north', ...pays('smith', 25) }]],
    ['Field Setup has no split', [], saved],
  ])('says nothing when %s', async (_why, setup, shares) => {
    answer = () => north(setup);
    await openJob({ job_field_shares: shares });
    expect(payerReads).toEqual([['north']]);
    expect(screen.queryByText(/Field Setup now says/)).toBeNull();
  });

  it('only says it on a completed job', async () => {
    await openJob({ status: 'completed', job_field_shares: saved });
    expect(screen.getByText(`${LINE} This job is completed, so its split can't be changed here.`)).toBeInTheDocument();
    expect(useIt()).toBeNull();
  });

  it.each([['an invoiced job', { status: 'invoiced' }, 'at_completion'], ['a cancelled job', { status: 'cancelled' }, 'at_completion'],
    ['a tank job', {}, 'batch']] as const)('neither asks nor says anything on %s', async (_what, overrides, path) => {
    stockPath.path = path;
    await openJob({ ...overrides, job_field_shares: saved });
    expect(payerReads).toEqual([]);
    expect(screen.queryByText(/Field Setup now says/)).toBeNull();
  });

  it.each<[string, () => Answer | Promise<Answer>]>([
    ['fails', () => FAILED], ['never answers', () => new Promise<Answer>(() => {})], ['leaves the field out', () => ({ data: [], error: null })],
  ])('shows nothing and never holds up a save when this read %s', async (_how, reply) => {
    answer = reply;
    await openJob({ job_field_shares: saved });
    expect(payerReads).toEqual([['north']]);
    expect(screen.queryByText(/Field Setup now says|couldn't load|Loading billing/)).toBeNull();
    expect(percents()).toEqual(['60', '40']);
    await save();
    expect(errors()).toEqual([]);
    expect(saves()[0].field_shares).toEqual(saved);
  });

  it('shows nothing while it asks again after a save', async () => {
    answer = (_ids, n) => (n === 1 ? north(now()) : new Promise<Answer>(() => {}));
    await openJob({ job_field_shares: saved });
    expect(screen.getByText(LINE)).toBeInTheDocument();
    await save();
    await waitFor(() => expect(payerReads).toHaveLength(2));
    expect(screen.queryByText(LINE)).toBeNull();
    expect(percents()).toEqual(['60', '40']);
  });

  it('does not stand in for the read a save waits for: a field with no saved split stays blocked', async () => {
    answer = (_ids, n) => (n === 1 ? FAILED : north(now()));
    await openJob();
    expect(payerReads).toHaveLength(2);
    expect(percents()).toEqual([]);
    expect(useIt()).toBeNull();
    await save();
    expect(saves()).toEqual([]);
    expect(errors()).toEqual([NOT_READ]);
  });

  describe("Use the field's split reads the field again", () => {
    const FAILED_WORDS = "We couldn't load the field's split. Nothing was changed. Try again.";
    /** Opens the job on Field Setup's 25/75, with the button's own read held open and pressed. */
    const pressHeld = async (overrides: Record<string, unknown> = {}) => {
      const reading = held();
      answer = (_ids, n) => (n === 2 ? reading.promise : north(now()));
      await openJob({ job_field_shares: saved, ...overrides });
      await press("Use the field's split");
      expect(payerReads).toHaveLength(2);
      return reading;
    };

    it('applies what Field Setup says when it is pressed, not what the page read earlier', async () => {
      answer = (_ids, n) => north(now(n === 1 ? 25 : 10));
      await openJob({ job_field_shares: saved });
      expect(screen.getByText(LINE)).toBeInTheDocument();
      await press("Use the field's split");
      expect(percents()).toEqual(['10', '90']);
      expect(screen.queryByText(/Field Setup now says/)).toBeNull();
      await save();
      expect(saves()[0].field_shares.map((share) => share.split_pct)).toEqual([10, 90]);
    });

    it.each<[string, Answer]>([['fails', FAILED], ['leaves the field out', { data: [], error: null }]])(
      'changes nothing and says so when that read %s; a save still works, and so does another press', async (_how, reply) => {
        answer = (_ids, n) => (n === 2 ? reply : north(now()));
        await openJob({ job_field_shares: saved });
        await press("Use the field's split");
        expect(screen.getByText(FAILED_WORDS)).toBeInTheDocument();
        expect(percents()).toEqual(['60', '40']);
        expect(unsaved.dirty).toBe(false);
        expect(screen.queryByText(NOT_READ)).toBeNull();
        await press("Use the field's split");
        expect(screen.queryByText(FAILED_WORDS)).toBeNull();
        expect(percents()).toEqual(['25', '75']);
      });

    it('saves the job as it stands after a failed press', async () => {
      answer = (_ids, n) => (n === 2 ? FAILED : north(now()));
      await openJob({ job_field_shares: saved });
      await press("Use the field's split");
      await save();
      expect(saves()[0].field_shares).toEqual(saved);
    });

    it.each([['the same split as the job', now(60)], ['no split', []]])(
      'changes nothing and lets the line go when Field Setup now has %s', async (_what, setup) => {
        answer = (_ids, n) => north(n === 1 ? now() : setup);
        await openJob({ job_field_shares: saved });
        await press("Use the field's split");
        expect(percents()).toEqual(['60', '40']);
        expect(unsaved.dirty).toBe(false);
        expect(screen.queryByText(/Field Setup now says/)).toBeNull();
      });

    it('makes Save, Start and Complete wait while it is reading', async () => {
      const reading = await pressHeld();
      expect(useIt()).toBeDisabled();
      await save();
      expect(errors()).toEqual(['Loading billing information for North 40. Please wait before saving.']);
      await press('Start Job');
      await press('Complete Job');
      expect(mockRpc).not.toHaveBeenCalledWith('start_job', expect.anything());
      expect(screen.queryByRole('dialog', { name: 'Complete Job' })).toBeNull();
      expect(mockToast.mock.calls.filter(([kind]) => kind === 'warning')).toHaveLength(2);
      await reading.reply(north(now()));
      expect(percents()).toEqual(['25', '75']);
    });

    it.each<[string, () => Promise<unknown>, string[], SentShare[]?]>([
      ['the field was removed', () => press('Remove field'), [], []],
      ['the customer was changed', () => changeJobCustomer('jones'), [], []],
      ['the field was put in another field\'s place', async () => {
        await act(async () => { fireEvent.change(screen.getByPlaceholderText('Select field...'), { target: { value: 'Home' } }); });
        await act(async () => { fireEvent.click(within(screen.getByRole('listbox')).getByText('Home Place')); });
        await settled();
      }, ['100'], [{ field_id: 'home', ...pays('smith', 100) }]],
      ['a percent was typed', async () => { fireEvent.change(screen.getAllByPlaceholderText('%')[0], { target: { value: '55' } }); }, ['55', '40']],
      ['a share was added', () => press('Add customer share'), ['60', '40', '']],
      ['a share was removed', async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Remove share' })[0]); }, ['40']],
    ])('drops the reply when %s meanwhile', async (_what, meanwhile, left, sent) => {
      const reading = await pressHeld();
      const rest = answer;
      answer = (ids, n) => (ids.includes('home') && n > 2
        ? { data: [{ id: 'home', customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults: [] }], error: null } : rest(ids, n));
      await meanwhile();
      await reading.reply(north(now()));
      expect(percents()).toEqual(left);
      if (!sent) return;
      // A field that left the job must not come back as payers nobody can see.
      await save();
      expect(saves()[0].field_shares).toEqual(sent);
    });

    it('drops the reply when the job was reloaded meanwhile', async () => {
      const rpc = mockRpc.getMockImplementation()!;
      mockRpc.mockImplementation((name: string) => (name === 'edit_jobs'
        ? Promise.resolve({ data: { updated: [], cancelled: ['job-a'], deleted: [], skipped: [] }, error: null }) : rpc(name)));
      const reading = await pressHeld();
      job = { ...job, status: 'cancelled' };
      await press('Cancel Job');
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Cancel Job' }).at(-1)!); });
      await settled();
      await reading.reply(north(now()));
      expect(percents()).toEqual(['60', '40']);
      expect(unsaved.dirty).toBe(false);
    });

    it('shows a payer it brings in by name when the page does not have that customer yet', async () => {
      answer = (_ids, n) => north(n === 1 ? now() : [{ ...pays('new', 100), payer: { farm_name: 'New Farm' } }]);
      await openJob({ job_field_shares: saved });
      await press("Use the field's split");
      expect(payerNames()).toEqual(['New Farm']);
    });

    it('still says a customer listed twice is not what Field Setup has', async () => {
      answer = () => north([{ ...pays('jones', 100), payer: { farm_name: 'Jones Farm' } }]);
      await openJob({ job_field_shares: [{ field_id: 'north', ...pays('jones', 100) }] });
      expect(useIt()).toBeNull();
      await press('Add customer share');
      await pickLastPayer('Jones Farm');
      const [first, second] = screen.getAllByPlaceholderText('%');
      fireEvent.change(first, { target: { value: '50' } });
      fireEvent.change(second, { target: { value: '50' } });
      expect(useIt()).toBeEnabled();
      await press("Use the field's split");
      expect(percents()).toEqual(['100']);
    });

    it('keeps the failure words and the button when removing another field clears the comparison', async () => {
      const home = { field_id: 'home', ...pays('smith', 100) };
      answer = (_ids, n) => (n === 1 ? north(now()) : FAILED);
      await openJob({ status: 'in_progress', job_fields: [jobField('north', 'North 40'), jobField('home', 'Home Place', 1)], job_field_shares: [...saved, home] });
      await press("Use the field's split");
      expect(screen.getByText(FAILED_WORDS)).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getAllByTitle('Remove field')[1]); });
      await settled();
      expect(payerReads).toHaveLength(3);
      expect(screen.queryByText(/Field Setup now says/)).toBeNull();
      expect(screen.getByText(FAILED_WORDS)).toBeInTheDocument();
      expect(useIt()).toBeEnabled();
      answer = () => north(now());
      await press("Use the field's split");
      expect(percents()).toEqual(['25', '75']);
      expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    });

    it.each([['the split already on the job', saved], ['no split', []]])('keeps the failure words and the button when the comparison then finds %s', async (_what, split) => {
      const home = { field_id: 'home', ...pays('smith', 100) };
      const pressed = held();
      answer = (_ids, n) => (n === 1 ? north(now()) : n === 2 ? pressed.promise : north(split));
      await openJob({ status: 'in_progress', job_fields: [jobField('north', 'North 40'), jobField('home', 'Home Place', 1)], job_field_shares: [...saved, home] });
      await press("Use the field's split");
      await act(async () => { fireEvent.click(screen.getAllByTitle('Remove field')[1]); });
      await settled();
      expect(payerReads).toHaveLength(3);
      await pressed.reply(FAILED);
      expect(screen.getByText(FAILED_WORDS)).toBeInTheDocument();
      expect(screen.queryByText(/Field Setup now says/)).toBeNull();
      expect(useIt()).toBeEnabled();
      answer = () => north(now());
      await press("Use the field's split");
      expect(percents()).toEqual(['25', '75']);
      expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    });

    it('an older read that arrives last does not replace the newer comparison', async () => {
      const older = held();
      answer = (ids, n) => (n === 1 ? older.promise : ids.includes('north') ? north(now()) : { data: [], error: null });
      await openJob({ job_fields: [] });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Select locations on map' })); });
      await act(async () => { fireEvent.click(await screen.findByText('Map adds North 40')); });
      await settled();
      expect(payerReads).toHaveLength(2);
      await older.reply(north(now(50)));
      expect(percents()).toEqual(['50', '50']);
      expect(screen.getByText(LINE)).toBeInTheDocument();
    });

    it.each([['Complete Job', 'goes through', { data: { record_number: 'AR-1' }, error: null }, 'completed'],
      ['Complete Job', 'is refused because an earlier try already ran', { data: null, error: { message: 'IDEMPOTENCY_INTENT_MISMATCH' } }, 'in_progress'],
      ['Cancel Job', 'goes through', null, 'cancelled']] as const)('is locked while the job reloads after %s %s', async (name, _how, completion, status) => {
      const rpc = mockRpc.getMockImplementation()!;
      let finish: () => void = () => {};
      mockRpc.mockImplementation((fn: string) => {
        // From here on every load of the job waits: the reload stays open.
        if (fn === 'edit_jobs' || fn === 'complete_job') jobHeld = new Promise<void>((resolve) => { finish = resolve; });
        if (fn === 'edit_jobs') return Promise.resolve({ data: { updated: [], cancelled: ['job-a'], deleted: [], skipped: [] }, error: null });
        if (fn === 'complete_job') return Promise.resolve(completion);
        return rpc(fn);
      });
      await openJob({ status: 'in_progress', total_acres: 40, job_field_shares: saved.map((share, i) => ({ id: `share-${i}`, ...share })) });
      expect(useIt()).toBeEnabled();
      await press(name);
      if (name === 'Complete Job') {
        const form = within(screen.getByRole('dialog', { name }));
        const acres = form.queryByLabelText(/North 40/); // only where the form asks for the acres sprayed
        if (acres) fireEvent.change(acres, { target: { value: '40' } });
        await act(async () => { fireEvent.click(form.getByRole('button', { name })); });
      }
      await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name })); });
      await settled();
      expect(screen.queryByRole('dialog', { name })).toBeNull();
      expect(useIt()).toBeDisabled();
      job = { ...job, status };
      await act(async () => { finish(); });
      await settled();
      if (status === 'in_progress') {
        expect(useIt()).toBeEnabled();
        return;
      }
      expect(useIt()).toBeNull();
      expect(screen.queryAllByText(/Field Setup now says .* This job is completed, so its split can't be changed here\./)).toHaveLength(status === 'completed' ? 1 : 0);
      if (status === 'cancelled') expect(screen.queryByText(/Field Setup now says/)).toBeNull();
    });

    it('is locked while the job reloads because somebody else finished it', async () => {
      await openJob({ status: 'in_progress', total_acres: 40, job_field_shares: saved.map((share, i) => ({ id: `share-${i}`, ...share })) });
      await press('Complete Job');
      const form = within(screen.getByRole('dialog', { name: 'Complete Job' }));
      fireEvent.change(form.getByLabelText(/North 40/), { target: { value: '40' } });
      await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Complete Job' })); });
      job = { ...job, status: 'completed' };
      // The check before completing reads the job as it is now; only the page's own reload after it waits.
      let finish: () => void = () => {};
      const reload = new Promise<void>((resolve) => { finish = resolve; });
      const serve = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        const query = serve(table);
        if (table === 'jobs') {
          const select = query.select;
          query.select = (columns: unknown) => {
            if (String(columns).includes('payer:customers')) jobHeld = reload;
            return select(columns);
          };
        }
        return query;
      });
      await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Complete Job' })); });
      await settled();
      expect(mockRpc.mock.calls.filter(([fn]) => fn === 'complete_job')).toHaveLength(0);
      expect(screen.queryByRole('dialog', { name: 'Complete Job' })).toBeNull();
      expect(useIt()).toBeDisabled();
      await act(async () => { finish(); });
      await settled();
      expect(useIt()).toBeNull();
    });

    it("keeps the field's place and payer order, so the old split typed back leaves the job unchanged", async () => {
      const home = { field_id: 'home', ...pays('smith', 100) };
      answer = () => ({ data: [...north([...now()].reverse()).data!, { id: 'home', customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults: [] }], error: null });
      await openJob({ status: 'in_progress', job_fields: [jobField('north', 'North 40'), jobField('home', 'Home Place', 1)], job_field_shares: [...saved, home] });
      await press("Use the field's split");
      expect(percents()).toEqual(['25', '75', '100']);
      expect(unsaved.dirty).toBe(true);
      const [smith, jones] = screen.getAllByPlaceholderText('%');
      fireEvent.change(smith, { target: { value: '60' } });
      fireEvent.change(jones, { target: { value: '40' } });
      expect(unsaved.dirty).toBe(false);
    });

    it('shows no older comparison after Try again loaded the split', async () => {
      answer = (_ids, n) => (n === 1 ? FAILED : north(now(n === 2 ? 50 : 25)));
      await openJob();
      await pressPayerRetry();
      await settled();
      expect(percents()).toEqual(['25', '75']);
      expect(payerReads).toHaveLength(3);
      expect(screen.queryByText(/Field Setup now says/)).toBeNull();
    });

    it('is refused at Save when it would remove a payer linked to a crop program, and the page keeps the edit', async () => {
      answer = () => north([{ ...pays('smith', 100), payer: { farm_name: 'Smith Farm' } }]);
      await openJob({ job_field_shares: saved });
      await press("Use the field's split");
      expect(payerNames()).toEqual(['Smith Farm']);
      saveReply = { data: null, error: { code: '23503',
        message: 'update or delete on table "job_field_shares" violates foreign key constraint "job_payer_program_links_saved_split_fk" on table "job_payer_program_links"' } };
      await save();
      expect(saves()).toHaveLength(1);
      expect(errors()).toEqual([expect.stringContaining('remove the paying farm’s plan link before removing that farm from the split')]);
      expect(payerNames()).toEqual(['Smith Farm']);
      expect(unsaved.dirty).toBe(true);
    });
  });
});

describe('the Field box and the payer box keep their value', () => {
  type Saved = Record<string, unknown>;
  const fieldBoxes = () => screen.getAllByPlaceholderText('Select field...');
  const payerBoxes = () => screen.getAllByPlaceholderText('Select customer...');
  const shown = (boxes: HTMLElement[]) => boxes.map((box) => (box as HTMLInputElement).value);
  const listOf = (box: HTMLElement) => {
    fireEvent.focus(box);
    const names = within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent);
    fireEvent.blur(box);
    return names;
  };
  const GESTURES: [string, (box: HTMLElement) => void][] = [
    ['Tab', () => {}],
    ['Enter without typing', (box) => fireEvent.keyDown(box, { key: 'Enter' })],
    ['Escape', (box) => fireEvent.keyDown(box, { key: 'Escape' })],
    ['typed text that was not picked', (box) => fireEvent.change(box, { target: { value: 'Fa' } })],
  ];
  /** Goes through every Field and payer box one way, and leaves each. */
  const goThrough = async (gesture: (box: HTMLElement) => void) => {
    for (const box of [...fieldBoxes(), ...payerBoxes()]) {
      fireEvent.focus(box);
      gesture(box);
      fireEvent.blur(box);
    }
    await settled();
  };
  const northShare = (customer: string, split_pct: number, is_primary: boolean, payer?: unknown): Saved => (
    { field_id: 'north', ...pays(customer, split_pct, is_primary), ...(payer === undefined ? {} : { payer }) });
  const old = northShare('old', 70, true, { farm_name: 'Old Farm', is_active: false });
  const field = (id: string, field_name: string, customer_id: string) => ({ id, field_name, customer_id, is_active: true });

  // Before, leaving a box (after Tab, Enter or Escape) lost or swapped a value in these; typed text only left it without its name. `job_fields` is left out where it is Jones's North 40 on Smith's job.
  const CASES: { what: string; setUp?: () => void; job: Saved; fields: string[]; payers: string[] }[] = [
    { what: "another customer's field, and an inactive payer",
      job: { job_field_shares: [old, northShare('smith', 30, false, { farm_name: 'Smith Farm', is_active: true })] },
      fields: ['North 40 (Jones Farm)'], payers: ['Old Farm (inactive)', 'Smith Farm'] },
    { what: "an inactive payer on the job customer's own field",
      job: { job_fields: [jobField('home', 'Home Place')], job_field_shares: [{ ...old, field_id: 'home' }, { ...northShare('smith', 30, false), field_id: 'home' }] },
      fields: ['Home Place'], payers: ['Old Farm (inactive)', 'Smith Farm'] },
    { what: "a payer whose name an earlier entry contains, on the job customer's own field",
      setUp: () => { listedCustomers = [{ ...LISTED_CUSTOMERS[0], id: 'big', farm_name: 'Big Jones Farm' }, ...LISTED_CUSTOMERS]; },
      job: { job_fields: [jobField('home', 'Home Place')], job_field_shares: [{ ...northShare('jones', 100, true), field_id: 'home' }] },
      fields: ['Home Place'], payers: ['Jones Farm'] },
    { what: 'a field and a payer whose names other entries contain',
      setUp: () => {
        moreFields = [field('jones-north', 'North', 'jones'), field('smith-north', 'Far North', 'smith')];
        listedCustomers = [{ ...LISTED_CUSTOMERS[0], id: 'big', farm_name: 'Big Jones Farm' }, ...LISTED_CUSTOMERS];
      },
      job: { job_fields: [jobField('jones-north', 'North')], job_field_shares: [{ ...northShare('jones', 70, true), field_id: 'jones-north' }, { ...northShare('smith', 30, false), field_id: 'jones-north' }] },
      fields: ['North (Jones Farm)'], payers: ['Jones Farm', 'Smith Farm'] },
    { what: 'a field with the same name as one of the job customer',
      setUp: () => { moreFields = [field('jones-home', 'Home Place', 'jones')]; },
      job: { job_fields: [jobField('jones-home', 'Home Place')], job_field_shares: [{ ...northShare('jones', 100, true), field_id: 'jones-home' }] },
      fields: ['Home Place (Jones Farm)'], payers: ['Jones Farm'] },
    { what: 'names that are only spaces',
      setUp: () => {
        moreFields = [field('blank', '   ', 'smith')];
        listedCustomers = [...LISTED_CUSTOMERS, { ...LISTED_CUSTOMERS[0], id: 'nameless', farm_name: ' ' }];
      },
      job: { job_fields: [jobField('blank', '  ')], job_field_shares: [{ ...northShare('nameless', 100, true, { farm_name: ' ', is_active: true }), field_id: 'blank' }] },
      fields: ['Field (name not loaded)'], payers: ['Customer (name not loaded)'] },
    { what: 'two payers with the same farm name',
      setUp: () => { listedCustomers = [{ ...LISTED_CUSTOMERS[0], id: 'twin', farm_name: 'Jones Farm', account_number: 'A-2' }, { ...LISTED_CUSTOMERS[1], account_number: 'A-1' }, LISTED_CUSTOMERS[0]]; },
      job: { job_field_shares: [northShare('jones', 70, true), northShare('smith', 30, false)] },
      fields: ['North 40 (Jones Farm (A-1))'], payers: ['Jones Farm (A-1)', 'Smith Farm'] },
    { what: 'a customers list that failed to load',
      setUp: () => { listedCustomers = null; },
      job: { job_field_shares: [northShare('jones', 70, true, { farm_name: 'Jones Farm', is_active: true }), northShare('smith', 30, false, null)] },
      fields: ['North 40'], payers: ['Jones Farm', 'Customer (name not loaded)'] },
  ];

  describe.each(CASES)('$what', ({ setUp, job: saved, fields, payers }) => {
    it.each(GESTURES)('%s', async (_how, gesture) => {
      setUp?.();
      await openJob({ status: 'in_progress', ...saved });
      const before = percents();
      const names = [shown(fieldBoxes()), shown(payerBoxes())];
      await goThrough(gesture);
      expect(percents()).toEqual(before);
      expect(unsaved.dirty).toBe(false);
      expect(payerReads).toEqual([]);
      expect(names).toEqual([fields, payers]);
      expect([shown(fieldBoxes()), shown(payerBoxes())]).toEqual([fields, payers]);
    });
  });

  it('a date-only save after going through every box sends the job as it was, and none of the names shown', async () => {
    const chemical = { id: 'chem-1', product_id: 'weed', product: { product_name: 'Weedout' }, quantity: 80, unit: 'Gal', rate_per_acre: 1, rate_unit: 'Gal',
      price_per_unit_cents: 1500, cost_per_unit_cents: 500, customer_supplied: false, sort_order: 0 };
    await openJob({
      status: 'in_progress', job_fields: [{ ...jobField('north', 'North 40'), crop: 'Corn', planted_acres: 38 }, jobField('home', 'Home Place', 1)], job_chemicals: [chemical],
      job_field_shares: [old, northShare('smith', 30, false), { field_id: 'home', ...pays('smith', 100) }],
    });
    for (const [, gesture] of GESTURES) await goThrough(gesture);
    setDate('2026-03-09');
    await save();
    expect(errors()).toEqual([]);
    const args = mockRpc.mock.calls.find(([name]) => name === 'save_job')![1] as { p_job_payload: Saved; p_fields: Saved[]; p_chemicals: Saved[] };
    expect(args.p_job_payload).toMatchObject({ customer_id: 'smith', job_date: '2026-03-09' });
    expect(withoutMarks(args.p_job_payload.field_shares as unknown as SentShare[])).toEqual([
      { field_id: 'north', ...pays('old', 70) }, { field_id: 'north', ...pays('smith', 30, false) }, { field_id: 'home', ...pays('smith', 100) }]);
    expect(args.p_fields).toEqual([
      expect.objectContaining({ field_id: 'north', acres_to_treat: 40, planted_acres: '38', crop: 'Corn', sort_order: 0 }),
      expect.objectContaining({ field_id: 'home', acres_to_treat: 40, sort_order: 1 })]);
    expect(args.p_chemicals).toEqual([expect.objectContaining({ id: 'chem-1', product_id: 'weed', quantity: 80, unit: 'Gal', rate_per_acre: 1, rate_unit: 'Gal', price_per_unit_cents: 1500 })]);
    expect(JSON.stringify(args)).not.toMatch(/Old Farm|inactive|Jones Farm|payerLabel|"payer"/);
  });

  it('says a payer is inactive as soon as a reload of the job says so, while the customers list is older', async () => {
    const jones = (is_active: boolean) => ({ job_field_shares: [northShare('jones', 100, true, { farm_name: 'Jones Farm', is_active })] });
    await openJob(jones(true));
    expect(shown(payerBoxes())).toEqual(['Jones Farm']);
    setDate('2026-03-09');
    job = { ...job, ...jones(false), job_date: '2026-03-09' };
    await save();
    expect(shown(payerBoxes())).toEqual(['Jones Farm (inactive)']);
    expect(unsaved.dirty).toBe(false);
  });

  it("shows the owner of a field picked on the map that the page's list does not have, before and after a save, and sends nothing of it", async () => {
    mapPick = { field_id: 'new', field_name: 'Home Place', customer_id: 'jones', customer_name: 'Jones Farm', crop: null, billable_acres: 40 };
    listedCustomers = LISTED_CUSTOMERS.filter((c) => c.id !== 'jones'); // only the map knows the name
    answer = () => ({ data: [{ id: 'new', customer_id: 'jones', owner: { farm_name: 'Jones Farm' }, billing_defaults: [] }], error: null });
    await openJob({ status: 'in_progress', job_fields: [jobField('home', 'Home Place')], job_field_shares: [{ field_id: 'home', ...pays('smith', 100) }] });
    await press('Select locations on map');
    await act(async () => { fireEvent.click(await screen.findByText('Map adds North 40')); });
    await settled();
    expect(shown(fieldBoxes())).toEqual(['Home Place', 'Home Place (Jones Farm)']);
    job = { ...job, job_fields: [jobField('home', 'Home Place'), jobField('new', 'Home Place', 1)],
      job_field_shares: [{ field_id: 'home', ...pays('smith', 100) }, { field_id: 'new', ...pays('jones', 100) }] };
    await save();
    expect(saves()).toHaveLength(1);
    const args = mockRpc.mock.calls.find(([name]) => name === 'save_job')![1];
    expect(JSON.stringify(args)).not.toMatch(/Jones Farm|pickedOwner|customer_name/);
    expect(shown(fieldBoxes())).toEqual(['Home Place', 'Home Place (Jones Farm)']);
    expect(unsaved.dirty).toBe(false);
  });

  it("the page's own list decides whose a field is, not an older pick on the map", async () => {
    moreFields = [field('new', 'Home Place', 'smith')];
    mapPick = { field_id: 'new', field_name: 'Home Place', customer_id: 'jones', customer_name: 'Jones Farm', crop: null, billable_acres: 40 };
    answer = () => ({ data: [{ id: 'new', customer_id: 'smith', owner: { farm_name: 'Smith Farm' }, billing_defaults: [] }], error: null });
    await openJob({ job_fields: [jobField('home', 'Home Place')], job_field_shares: [{ field_id: 'home', ...pays('smith', 100) }] });
    await press('Select locations on map');
    await act(async () => { fireEvent.click(await screen.findByText('Map adds North 40')); });
    await settled();
    expect(shown(fieldBoxes())).toEqual(['Home Place', 'Home Place']);
  });

  it('picking the payer the row already has changes nothing, not even the note', async () => {
    await openJob();
    await pickLastPayer('Jones Farm');
    expect(screen.getByText(OWNER_NOTE)).toBeInTheDocument();
    expect(unsaved.dirty).toBe(false);
  });

  it("does not end a running Use the field's split when the same payer is picked", async () => {
    stockPath.path = 'at_completion';
    const reading = held();
    const now = north([{ ...pays('smith', 25, false), payer: { farm_name: 'Smith Farm' } }, { ...pays('jones', 75), payer: { farm_name: 'Jones Farm' } }]);
    answer = (_ids, n) => (n === 2 ? reading.promise : now);
    await openJob({ job_field_shares: [northShare('smith', 60, false), northShare('jones', 40, true)] });
    await press("Use the field's split");
    await pickLastPayer('Jones Farm');
    await reading.reply(now);
    expect(percents()).toEqual(['25', '75']);
  });

  it('a newly picked payer keeps the name when the customers list then fails to load', async () => {
    await openJob({ job_field_shares: [northShare('smith', 100, true)], job_chemicals: [{ id: 'chem-1', product_id: 'weed', product: { product_name: 'Weedout' },
      quantity: 40, unit: 'Gal', rate_per_acre: 1, rate_unit: 'Gal', price_per_unit_cents: 1500, cost_per_unit_cents: 500, customer_supplied: false, sort_order: 0 }] });
    await pickLastPayer('Jones Farm');
    listedCustomers = null;
    // Saving a recipe reads the page's lists again.
    await press('Save as Recipe');
    const dialog = within(screen.getByRole('dialog', { name: 'Save as Recipe' }));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Mix' } });
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Save Recipe' })); });
    await settled();
    expect(screen.getByText(/The customers list could not be loaded/)).toBeInTheDocument();
    expect(shown(payerBoxes())).toEqual(['Jones Farm']);
  });

  it('gives a listed name that is only spaces the same words', async () => {
    listedCustomers = [...LISTED_CUSTOMERS, { ...LISTED_CUSTOMERS[0], id: 'nameless', farm_name: ' ' }];
    await openJob({ job_field_shares: [northShare('smith', 100, true)] });
    fireEvent.change(payerBoxes()[0], { target: { value: 'not loaded' } });
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Customer (name not loaded)']);
  });

  // This held before too.
  it('still clears a box that is emptied on purpose, and forgets the name', async () => {
    await openJob({ job_field_shares: [old, northShare('smith', 30, false)] });
    fireEvent.focus(payerBoxes()[0]);
    fireEvent.change(payerBoxes()[0], { target: { value: '' } });
    fireEvent.blur(payerBoxes()[0]);
    expect(shown(payerBoxes())).toEqual(['', 'Smith Farm']);
    fireEvent.focus(fieldBoxes()[0]);
    fireEvent.change(fieldBoxes()[0], { target: { value: '' } });
    fireEvent.blur(fieldBoxes()[0]);
    expect(shown(fieldBoxes())).toEqual(['']);
    expect(screen.queryByText('Customer Shares')).toBeNull();
  });

  it("adds a row's own field and payer to that row only, and nothing to an empty one", async () => {
    await openJob({
      job_fields: [jobField('north', 'North 40'), jobField('home', 'Home Place', 1)],
      job_field_shares: [old, northShare('smith', 30, false), { field_id: 'home', ...pays('smith', 100) }],
    });
    await press('Add Field');
    expect(listOf(fieldBoxes()[0])).toEqual(['North 40 (Jones Farm)']);
    fireEvent.change(fieldBoxes()[2], { target: { value: 'o' } });
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Home Place']);
    fireEvent.change(fieldBoxes()[2], { target: { value: '' } });
    fireEvent.blur(fieldBoxes()[2]);
    fireEvent.change(payerBoxes()[1], { target: { value: 'Farm' } });
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Smith Farm', 'Jones Farm']);
  });
});
