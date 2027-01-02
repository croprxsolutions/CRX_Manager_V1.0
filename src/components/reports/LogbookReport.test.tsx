import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildInMemoryQuery, pagedRpcReply } from '../../test-utils/inMemoryQuery';
import LogbookReport from './LogbookReport';
import { Sentry } from '../../lib/sentry';

const { rpc, toast, downloadReportPdf } = vi.hoisted(() => ({
  rpc: vi.fn(), toast: vi.fn(), downloadReportPdf: vi.fn(),
}));

vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(),
  supabase: {
    from: () => buildInMemoryQuery([{ id: 'farm-a', farm_name: 'Farm A', field_name: 'South', is_active: true }, { id: 'farm-b', farm_name: 'Farm B' }]),
    rpc,
  },
}));
vi.mock('../../lib/reportPdf', () => ({ downloadReportPdf }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const row = (record_number: string) => ({ record_id: record_number, record_number, application_date: '2026-11-02' });
const changeDate = (side: 'start' | 'end', value: string) => fireEvent.change(screen.getByLabelText(`Report ${side} date`), { target: { value } });
const changeCustomer = (value: string) => fireEvent.change(screen.getByLabelText('Select customer'), { target: { value } });

async function fileText(file: unknown): Promise<string> {
  if (!(file instanceof Blob)) throw new Error('Expected a CSV file');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function expectExportsUnavailable() {
  expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'PDF' })).not.toBeInTheDocument();
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset();
  rpc.mockImplementation(() => pagedRpcReply({ data: [row('Record A')], error: null }));
});

afterEach(() => { vi.restoreAllMocks(); });

it('flags reversed dates before an entity is picked', async () => {
  render(<LogbookReport />);
  await screen.findByRole('option', { name: 'Farm A' });
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-10-31');
  expect(screen.getByText('End date must be on or after start date')).toBeInTheDocument();
  expect(rpc).not.toHaveBeenCalled();
});

it.each(['customer', 'faa'] as const)('requires both dates and labels both %s exports with the loaded range', async (tab) => {
  render(<LogbookReport />);
  expect(screen.queryByRole('button', { name: 'All Time' })).not.toBeInTheDocument();
  if (tab === 'faa') {
    fireEvent.click(screen.getByRole('button', { name: 'FAA Aerial' }));
  } else {
    await screen.findByRole('option', { name: 'Farm A' });
    changeCustomer('farm-a');
  }
  changeDate('start', '2026-11-01');
  expect(screen.queryByText(/^No .*records$/)).not.toBeInTheDocument();
  changeDate('end', '2026-10-31');
  expect(screen.getByText('End date must be on or after start date')).toBeInTheDocument();
  expect(rpc).not.toHaveBeenCalled();
  expectExportsUnavailable();

  changeDate('end', '2026-11-30');
  await screen.findByText('Record A');
  expect(rpc).toHaveBeenCalledWith(
    tab === 'faa' ? 'get_logbook_faa' : 'get_logbook_by_customer',
    expect.objectContaining({ p_start_date: '2026-11-01', p_end_date: '2026-11-30' }),
    { count: 'exact' },
  );
  const createUrl = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  // A correction started after the logbook loaded: both exports read again and carry the mark.
  rpc.mockImplementation(() => pagedRpcReply({ data: [{ ...row('Record A'), being_corrected: true }], error: null }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  const csv = await fileText(createUrl.mock.lastCall?.[0]);
  const [header, record] = csv.split('\n');
  expect(header).toContain('"Date (report period 2026-11-01 to 2026-11-30)"');
  expect(header).toContain('Correction status');
  expect(record).toContain('"Record A"');
  expect(record).toContain('Being corrected');
  expect(screen.getByText('Being corrected')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  expect(downloadReportPdf).toHaveBeenCalledWith(expect.objectContaining({
    dateRange: { start: '2026-11-01', end: '2026-11-30' },
    data: [expect.objectContaining({ record_number: 'Record A (being corrected)' })],
  }));

  changeDate('start', '');
  expectExportsUnavailable();
  expect(screen.queryByText('Record A')).not.toBeInTheDocument();
  expect(rpc).toHaveBeenCalledTimes(3); // the load, then a fresh read for each export
});

it('discards an older customer response and keeps exports unavailable after a newer range fails', async () => {
  render(<LogbookReport />);
  await screen.findByRole('option', { name: 'Farm A' });
  changeCustomer('farm-a');
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  await screen.findByText('Record A');

  let finishOld!: (value: { data: ReturnType<typeof row>[]; error: null }) => void;
  const pending = new Promise<{ data: ReturnType<typeof row>[]; error: null }>((resolve) => { finishOld = resolve; });
  rpc.mockReturnValueOnce(pagedRpcReply(pending));
  changeDate('end', '2026-11-29');
  expectExportsUnavailable();
  expect(screen.queryByText('Record A')).not.toBeInTheDocument();

  rpc.mockReturnValueOnce(pagedRpcReply({ data: null, error: { message: 'Read failed' } }));
  changeCustomer('farm-b');
  expect(await screen.findByRole('alert')).toHaveTextContent('This list could not be loaded');
  await act(() => { finishOld({ data: [row('Late record')], error: null }); });

  expectExportsUnavailable();
  expect(screen.queryByText('Late record')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('This list could not be loaded');
});

it('shows a toast as well as Try again when the logbook read throws (#3022)', async () => {
  render(<LogbookReport />);
  await screen.findByRole('option', { name: 'Farm A' });
  changeCustomer('farm-a');
  rpc.mockImplementation(() => { throw new Error('socket hang up'); });
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');

  expect(await screen.findByRole('alert')).toHaveTextContent('This list could not be loaded');
  expect(toast).toHaveBeenCalledWith('error', 'Failed to load logbook. Try again.');
  expectExportsUnavailable();
});

it('shows a recorded zero gallons as 0, and only a missing volume as a dash (#3438)', async () => {
  rpc.mockImplementation(() => pagedRpcReply({ data: [
    { ...row('Zero volume'), total_volume: 0, total_volume_unit: 'gal' },
    { ...row('No volume'), total_volume: null, total_volume_unit: null },
  ], error: null }));
  render(<LogbookReport />);
  await screen.findByRole('option', { name: 'Farm A' });
  changeCustomer('farm-a');
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  const zero = (await screen.findByText('Zero volume')).closest('tr');
  const none = screen.getByText('No volume').closest('tr');
  if (!zero || !none) throw new Error('Expected report rows');
  // The Volume column itself, not a dash from another column (Luna).
  const column = screen.getAllByRole('columnheader').findIndex((h) => h.textContent?.trim() === 'Volume');
  expect(column).toBeGreaterThanOrEqual(0);
  const volume = (tr: Element) => tr.querySelectorAll('td')[column]?.textContent?.trim();
  expect(volume(zero)).toBe('0 gal');
  expect(volume(none)).toBe('-');
});

it('says volume and products are for the whole record on By Field, where acres are one field\'s (#3807)', async () => {
  rpc.mockImplementation(() => pagedRpcReply({ data: [{ ...row('Shared record'), field_name: 'South', total_acres: 25.5, total_volume: 750, total_volume_unit: 'gallons' }], error: null }));
  render(<LogbookReport />);
  const headings = () => screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
  fireEvent.click(screen.getByRole('button', { name: 'By Field' }));
  await screen.findByRole('option', { name: /^South/ });
  fireEvent.change(screen.getByLabelText('Select field'), { target: { value: 'farm-a' } });
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  await screen.findByText('Shared record');
  expect(screen.getByText('25.5')).toBeInTheDocument();
  expect(headings()).toContain('Volume (whole record)');
  const createUrl = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  const csv = await fileText(createUrl.mock.lastCall?.[0]);
  expect(csv.split('\n')[0]).toMatch(/Volume \(whole record\).*Products \(whole record\)/);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  const pdfHeaders = downloadReportPdf.mock.lastCall?.[0].columns.map((c: { header: string }) => c.header);
  expect(pdfHeaders).toEqual(expect.arrayContaining(['Volume (whole record)', 'Products (whole record)']));

  // The other tabs show the whole record's acres, so their headings stay as they were.
  fireEvent.click(screen.getByRole('button', { name: 'By Customer' }));
  await screen.findByRole('option', { name: 'Farm A' });
  changeCustomer('farm-a');
  await screen.findByText('Shared record');
  expect(headings()).toContain('Volume');
});

it('exports amounts to four decimals, not as the long ones some spray records hold', async () => {
  rpc.mockImplementation(() => pagedRpcReply({ data: [{ ...row('Record A'), total_acres: 40.1, total_volume: 0,
    product_data: [{ product_name: 'Herbicide', quantity: 7.974999999999999, unit: 'gal' }, { product_name: 'Dye', quantity: 0.0625, unit: 'gal' }, { product_name: 'Marker', quantity: 0.00002, unit: 'gal' }, { product_name: 'Water', quantity: 0, unit: 'gal' }] }], error: null }));
  render(<LogbookReport />);
  await screen.findByRole('option', { name: 'Farm A' });
  changeCustomer('farm-a');
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  await screen.findByText('Record A');
  const createUrl = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  const csv = await fileText(createUrl.mock.lastCall?.[0]);
  expect(csv).toContain('Herbicide (7.975 gal), Dye (0.0625 gal), Marker (0.00002 gal), Water (0 gal)');
  expect(csv).toMatch(/,"?40\.1"?,"?0"?,/);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  const pdf = (key: string) => downloadReportPdf.mock.lastCall?.[0].columns.find((c: { key: string }) => c.key === key).format;
  expect([pdf('total_acres')(40.10000000000001), downloadReportPdf.mock.lastCall?.[0].data[0].total_volume]).toEqual(['40.1', '0 (unit not filed)']);
});

it('says on By Customer, and in both its files, that a shared spray shows only this farm\'s part', async () => {
  // One farm's part of a record, and one whose part cannot be worked out: the amounts come back empty, never as the whole record's.
  rpc.mockImplementation(() => pagedRpcReply({ data: [
    { ...row('Shared record'), customer_name: 'Farm A', field_name: 'South', total_acres: 25.5, total_volume: 168.87417218543047, total_volume_unit: 'gal',
      product_data: [{ product_name: 'Invented Herbicide', quantity: 30.414238410596028, unit: 'gal', epa_registration: '987-654' }] },
    { ...row('No part'), customer_name: 'Farm A', field_name: 'South', total_acres: null, total_volume: null, total_volume_unit: 'gal',
      product_data: [{ product_name: 'Invented Herbicide', quantity: null, unit: 'gal', epa_registration: '987-654' }] },
  ], error: null }));
  render(<LogbookReport />);
  const note = /On a spray shared with another farm, acres and amounts are this farm's part, by acres, where known\. A spray on fields this farm no longer owns is shown whole\.$/;
  const part = ['Acres (part, if shared)', 'Volume (part, if shared)', 'Products (part, if shared)'];
  await screen.findByRole('option', { name: 'Farm A' });
  changeCustomer('farm-a');
  expect(screen.queryByText(note)).not.toBeInTheDocument();
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  const shared = (await screen.findByText('Shared record')).closest('tr');
  const unknown = screen.getByText('No part').closest('tr');
  expect(shared).toHaveTextContent('168.8742 gal');
  const headings = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
  const cell = (heading: string) => unknown?.querySelectorAll('td')[headings.indexOf(heading)]?.textContent?.trim();
  expect([cell('Acres'), cell('Volume')]).toEqual(['-', '-']);
  expect(screen.getByText(note)).toBeInTheDocument();

  const createUrl = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  const [header, first, second] = (await fileText(createUrl.mock.lastCall?.[0])).split('\n');
  for (const heading of part) expect(header).toContain(`"${heading}"`);
  expect(first).toContain('"25.5","168.8742"');
  expect(first).toContain('"Invented Herbicide (30.4142 gal) [EPA 987-654]"');
  expect(second).toContain('"South","","",');
  expect(second).toContain('"Invented Herbicide (amount not known) [EPA 987-654]"');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  const { footerNote, columns, data } = downloadReportPdf.mock.lastCall![0];
  expect(footerNote).toMatch(/^2 application records\. On a spray shared/);
  expect(footerNote).toMatch(note);
  expect(columns.map((c: { header: string }) => c.header)).toEqual(expect.arrayContaining(part));
  const pdf = (key: string) => columns.find((c: { key: string }) => c.key === key).format(data[1][key]);
  expect([pdf('total_acres'), data[1].total_volume, pdf('product_data')]).toEqual(['', '', 'Invented Herbicide (amount not known) [EPA 987-654]']);

  // The other tabs are not one farmer's list: no note, and their headings as before.
  fireEvent.click(screen.getByRole('button', { name: 'By Field' }));
  await screen.findByRole('option', { name: /^South/ });
  fireEvent.change(screen.getByLabelText('Select field'), { target: { value: 'farm-a' } });
  await screen.findByText('Shared record');
  expect(screen.queryByText(note)).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  expect((await fileText(createUrl.mock.lastCall?.[0])).split('\n')[0]).not.toContain('if shared');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  expect(downloadReportPdf.mock.lastCall![0].footerNote).toBe('2 application records');
  expect(downloadReportPdf.mock.lastCall![0].columns.map((c: { header: string }) => c.header).join()).not.toContain('if shared');
});

it('puts each state beside its own county when one aerial record covers several (#3807)', async () => {
  rpc.mockImplementation(() => pagedRpcReply({ data: [
    { ...row('Two states'), field_county: 'Adams IN, Paulding OH', field_state: null },
    { ...row('Comma in the county'), field_county: 'Adams, Wells', field_state: 'IN' },
    { ...row('One county'), field_county: 'Adams', field_state: 'IN' },
  ], error: null }));
  render(<LogbookReport />);
  fireEvent.click(screen.getByRole('button', { name: 'FAA Aerial' }));
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  expect(await screen.findByText('Adams IN, Paulding OH')).toBeInTheDocument();
  expect(screen.getByText('Adams, Wells, IN')).toBeInTheDocument();
  expect(screen.getByText('Adams, IN')).toBeInTheDocument();
});

it.each(['customer', 'faa'] as const)('puts the EPA number filed with each product in both %s files', async (tab) => {
  const product_data = [
    { product_id: 'p-1', product_name: 'Invented Herbicide', quantity: 20, unit: 'Gal', epa_registration: '987-654' },
    { product_id: 'p-2', product_name: 'Invented Adjuvant', quantity: 2, unit: 'Gal', epa_registration: null },
  ];
  rpc.mockImplementation(() => pagedRpcReply({ data: [{ ...row('Record A'), product_data }], error: null }));
  render(<LogbookReport />);
  if (tab === 'faa') {
    fireEvent.click(screen.getByRole('button', { name: 'FAA Aerial' }));
  } else {
    await screen.findByRole('option', { name: 'Farm A' });
    changeCustomer('farm-a');
  }
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  await screen.findByText('Record A');
  const createUrl = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const products = 'Invented Herbicide (20 Gal) [EPA 987-654], Invented Adjuvant (2 Gal)';
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  expect(await fileText(createUrl.mock.lastCall?.[0])).toContain(`"${products}"`);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  const { columns, data } = downloadReportPdf.mock.lastCall![0];
  const column = columns.find((c: { key: string }) => c.key === 'product_data');
  expect(column.format(data[0].product_data)).toBe(products.replace(', ', '\n'));
});

/** Opens a logbook on these rows and reads both its files: the CSV's rows by heading, and the PDF's as it is asked to print them. */
async function exportBoth(tab: 'customer' | 'faa', rows: Record<string, unknown>[]) {
  rpc.mockImplementation(() => pagedRpcReply({ data: rows, error: null }));
  render(<LogbookReport />);
  if (tab === 'faa') {
    fireEvent.click(screen.getByRole('button', { name: 'FAA Aerial' }));
  } else {
    await screen.findByRole('option', { name: 'Farm A' });
    changeCustomer('farm-a');
  }
  changeDate('start', '2026-11-01');
  changeDate('end', '2026-11-30');
  await screen.findByText(String(rows[0].record_number));
  const createUrl = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CSV' })); });
  const [header, ...lines] = (await fileText(createUrl.mock.lastCall?.[0])).split('\n')
    .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"')));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PDF' })); });
  const { columns, data } = downloadReportPdf.mock.lastCall![0] as {
    columns: { header: string; key: string; format?: (v: unknown) => string }[]; data: Record<string, unknown>[];
  };
  return {
    csv: lines.map((line) => Object.fromEntries(header.map((h, i) => [h, line[i]]))),
    pdf: data.map((d) => Object.fromEntries(columns.map((c) => [c.header, c.format ? c.format(d[c.key]) : d[c.key]]))),
  };
}

it('shows the state of an aerial field that has no county, on the screen and in both files', async () => {
  const { csv, pdf } = await exportBoth('faa', [
    { ...row('State only'), field_county: null, field_state: 'IN' },
    { ...row('Both'), field_county: 'Adams', field_state: 'IN' },
    { ...row('Several'), field_county: 'Adams IN, Paulding OH', field_state: null },
    { ...row('Neither'), field_county: null, field_state: null },
  ]);
  const headings = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
  const shown = ['State only', 'Both', 'Several', 'Neither'].map((name) =>
    screen.getByText(name).closest('tr')?.querySelectorAll('td')[headings.indexOf('County / State')]?.textContent);
  expect(shown).toEqual(['IN', 'Adams, IN', 'Adams IN, Paulding OH', '-']);
  for (const file of [csv, pdf]) expect(file.map((r) => r['County / State'])).toEqual(['IN', 'Adams, IN', 'Adams IN, Paulding OH', '']);
});

it.each(['customer', 'faa'] as const)('puts the legal description, the rate and the restricted-use mark in both %s files', async (tab) => {
  const { csv, pdf } = await exportBoth(tab, [
    { ...row('Full'), field_name: 'South', field_legal_description: 'NW ⅓ Sec 12, 40° 51′ N', product_data: [
      { product_name: 'Invented Herbicide', quantity: 20, unit: 'Gal', rate_per_acre: 2, rate_unit: 'qt', epa_registration: '987-654', is_rup: true },
      { product_name: 'Invented Adjuvant', quantity: null, unit: 'Gal', rate_per_acre: 0.25, rate_unit: 'pt/ac', epa_registration: null, is_rup: false },
      { product_name: 'Invented Dye', quantity: 1, unit: null, rate_per_acre: 2, rate_unit: null, epa_registration: null },
      { product_name: 'Invented Seed Coat', quantity: 1, unit: 'Gal', rate_per_acre: 4, rate_unit: 'oz/cwt', epa_registration: null },
      { product_name: 'Invented Oil', quantity: 1, unit: 'Gal', rate_per_acre: null, rate_unit: null, epa_registration: null },
    ] },
    { ...row('Bare'), field_name: 'North', field_legal_description: null, product_data: [] },
  ]);
  const part = tab === 'customer' ? ' (part, if shared)' : '';
  // A rate filed per something else keeps its own unit: "oz/cwt" never reads as per acre.
  const products = ['Invented Herbicide (20 Gal, rate 2 qt/ac) [EPA 987-654] [Restricted use]', 'Invented Adjuvant (amount not known, rate 0.25 pt/ac)',
    'Invented Dye (1 (unit not filed), rate 2/ac (unit not filed))', 'Invented Seed Coat (1 Gal, rate 4 oz/cwt)', 'Invented Oil (1 Gal)'];
  expect(csv.map((r) => r[`Products${part}`])).toEqual([products.join(', '), '']);
  expect(pdf.map((r) => r[`Products${part}`])).toEqual([products.join('\n').replace('[Restricted use]', '[Restricted\u00A0use]'), '']);
  expect(csv.map((r) => [r.Field, r['Legal description (on file today)']])).toEqual([['South', 'NW ⅓ Sec 12, 40° 51′ N'], ['North', '']]);
  // The PDF font cannot draw a third or a prime mark.
  expect(pdf.map((r) => r['Field and legal description'])).toEqual(["South\nLegal (on file today): NW 1/3 Sec 12, 40° 51' N", 'North']);
});

it('says an amount or a rate filed in words is not a measured number, and never reads a blank one as 0', async () => {
  const { csv, pdf } = await exportBoth('faa', [{ ...row('Old record'), product_data: [
    { product_name: 'Words', quantity: 'about 5', unit: 'gal', rate_per_acre: '1 to 2', rate_unit: 'pt' },
    { product_name: 'Number as text', quantity: '7.5', unit: 'gal' },
    { product_name: 'Blank', quantity: ' ', unit: 'gal', rate_per_acre: '' },
  ] }]);
  const products = ['Words (amount filed as "about 5" gal, not a measured number, rate filed as "1 to 2" pt, not a measured number)', 'Number as text (7.5 gal)', 'Blank (amount not known)'];
  expect([csv[0].Products, pdf[0].Products]).toEqual([products.join(', '), products.join('\n')]);
});

it('prints the volume\'s unit in both files', async () => {
  const { csv, pdf } = await exportBoth('customer', [
    { ...row('Liters'), total_volume: 50.00000000001, total_volume_unit: 'L' },
    { ...row('No unit'), total_volume: 50, total_volume_unit: null },
    { ...row('No volume'), total_volume: null, total_volume_unit: 'gal' },
  ]);
  const heading = 'Volume (part, if shared)';
  expect(csv.map((r) => [r[heading], r['Volume unit']])).toEqual([['50', 'L'], ['50', ''], ['', '']]);
  expect(pdf.map((r) => r[heading])).toEqual(['50 L', '50 (unit not filed)', '']);
});

it('says so when the PDF cannot be made, and does not claim success', async () => {
  const failure = new Error('Failed to fetch dynamically imported module');
  downloadReportPdf.mockRejectedValueOnce(failure);
  await exportBoth('customer', [row('Record A')]);
  expect(toast).toHaveBeenCalledWith('error', 'Could not create or download the PDF. Try again; if it keeps failing, export CSV instead.');
  expect(Sentry.captureException).toHaveBeenCalledWith(failure);
  expect(toast).not.toHaveBeenCalledWith('success', 'Logbook PDF generated');
});
