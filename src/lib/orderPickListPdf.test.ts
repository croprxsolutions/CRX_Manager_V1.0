// @vitest-environment jsdom
/**
 * orderPickListPdf.test.ts — Tests for warehouse pick list PDF generation
 * Follows the same jsPDF/autoTable mock pattern as deliveryPdf.test.ts
 */

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

// Settings company details (Company Info) the PDF letterhead and footer print.
const companyInfo = vi.hoisted(() => ({
  load: vi.fn(async () => ({ name: 'Prairie Ag Co', phone: '555-0100', email: '', address: '12 Main St Annapolis, IL 62413' })),
}));
vi.mock('./companyInfoForPdf', () => ({ loadCompanyInfoForPdf: companyInfo.load }));
import type { PickListData } from './orderPickListPdf';
import { CRX_GREEN, RED, AMBER } from './pdfTheme';

const OFF = { showManufacturer: false };
const ON = { showManufacturer: true };

// ── Mock jsPDF doc instance ─────────────────────────────────────────────

const mockDoc = {
  internal: { pageSize: { getWidth: () => 612, getHeight: () => 792 } },
  setFillColor: vi.fn(),
  rect: vi.fn(),
  setFont: vi.fn(),
  setFontSize: vi.fn(),
  setTextColor: vi.fn(),
  text: vi.fn(),
  setDrawColor: vi.fn(),
  line: vi.fn(),
  splitTextToSize: vi.fn((text: string) => [text]),
  getTextWidth: vi.fn(() => 50),
  addPage: vi.fn(),
  // Pages follow addPage, so a footer drawn on every page can be counted.
  getNumberOfPages: vi.fn(() => mockDoc.addPage.mock.calls.length + 1),
  setPage: vi.fn(),
  save: vi.fn(),
  lastAutoTable: { finalY: 400 },
};

vi.mock('jspdf', () => {
  function JsPDFMock() { return mockDoc; }
  return { default: JsPDFMock };
});

const mockAutoTable = vi.fn(
  (doc: Record<string, unknown>, opts: Record<string, unknown>) => {
    (doc as typeof mockDoc).lastAutoTable = {
      finalY: ((opts.startY as number) || 0) + 100,
    };
  }
);

vi.mock('jspdf-autotable', () => ({
  default: mockAutoTable,
}));

import {
  generatePickListPdf,
  downloadPickListPdf,
  downloadBatchPickListPdf,
} from './orderPickListPdf';

// ── Test Data ────────────────────────────────────────────────────────────

function makePickListData(
  overrides: Partial<PickListData> = {}
): PickListData {
  return {
    order_number: 'ORD-2026-050',
    order_name: 'Spring Program',
    order_date: '2026-03-15',
    farm_name: 'Smith Farm',
    contact_name: 'John Smith',
    phone: '555-1234',
    delivery_addresses: ['123 Farm Rd, Robinson, IL 62454'],
    items: [
      {
        product_name: 'Atrazine 4L',
        unit_size: 'Gallon',
        total_units_needed: 50,
        quantity_delivered: 20,
        quantity_remaining: 30,
        inventory_available: 100,
        has_shortage: false,
      },
      {
        product_name: 'Roundup PowerMax',
        unit_size: '2.5 Gallon',
        total_units_needed: 100,
        quantity_delivered: 0,
        quantity_remaining: 100,
        inventory_available: 40,
        has_shortage: true,
      },
    ],
    notes: 'Gate code: 1234',
    program_notes: 'Spring herbicide program',
    ...overrides,
  };
}

// ── generatePickListPdf ──────────────────────────────────────────────────

const warningLines = () => mockDoc.text.mock.calls
  .map((args: unknown[]) => args[0])
  .filter((t: unknown) => typeof t === 'string' && t.includes(' — Need '));

describe('generatePickListPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  it('returns a jsPDF document', async () => {
    const doc = await generatePickListPdf(makePickListData(), OFF);
    expect(doc).toBe(mockDoc);
  });

  it('renders the company header', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    expect(mockDoc.text).toHaveBeenCalledWith(
      'PRAIRIE AG CO',
      expect.any(Number),
      expect.any(Number),
    );
  });

  it('renders PICK LIST label', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasLabel = textCalls.some(
      (args: unknown[]) => args[0] === 'PICK LIST'
    );
    expect(hasLabel).toBe(true);
  });

  it('renders the order number', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasOrd = textCalls.some(
      (args: unknown[]) => args[0] === 'ORD-2026-050'
    );
    expect(hasOrd).toBe(true);
  });

  it('renders customer name', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasCust = textCalls.some(
      (args: unknown[]) => args[0] === 'Smith Farm'
    );
    expect(hasCust).toBe(true);
  });

  it('renders contact name and phone', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasContact = textCalls.some((args: unknown[]) => args[0] === 'John Smith');
    const hasPhone = textCalls.some((args: unknown[]) => args[0] === '555-1234');
    expect(hasContact).toBe(true);
    expect(hasPhone).toBe(true);
  });

  it('renders delivery address', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasAddrLabel = textCalls.some(
      (args: unknown[]) => args[0] === 'DELIVERY ADDRESS'
    );
    expect(hasAddrLabel).toBe(true);
    expect(mockDoc.splitTextToSize).toHaveBeenCalledWith(
      '123 Farm Rd, Robinson, IL 62454',
      expect.any(Number),
    );
  });

  it('handles no delivery addresses', async () => {
    await generatePickListPdf(makePickListData({ delivery_addresses: [] }), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasNoAddr = textCalls.some(
      (args: unknown[]) => args[0] === 'No delivery address on file'
    );
    expect(hasNoAddr).toBe(true);
  });

  it('renders items table with fulfillment columns', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    expect(mockAutoTable).toHaveBeenCalledTimes(1);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    expect(opts.head).toEqual([['Product', 'Unit', 'Ordered', 'Delivered', 'Remaining', 'Available', 'Status']]);
  });

  it('renders items table body with correct data', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    const body = opts.body as string[][];
    expect(body[0][0]).toBe('Atrazine 4L');
    expect(body[0][2]).toBe('50');
    expect(body[0][3]).toBe('20');
    expect(body[0][4]).toBe('30');
    expect(body[0][5]).toBe('100');
    expect(body[0][6]).toBe('OK');
  });

  it('marks shortage items with LOW status', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    const body = opts.body as string[][];
    expect(body[1][6]).toBe('LOW');
  });

  it('has didParseCell hook for cell highlighting', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    expect(typeof opts.didParseCell).toBe('function');
  });

  it('renders INVENTORY WARNINGS section when shortages exist', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasWarning = textCalls.some(
      (args: unknown[]) => args[0] === 'INVENTORY WARNINGS'
    );
    expect(hasWarning).toBe(true);
  });

  it('renders shortage details with product name and quantities', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasShortageDetail = textCalls.some(
      (args: unknown[]) =>
        typeof args[0] === 'string' &&
        args[0].includes('Roundup PowerMax') &&
        args[0].includes('Need 100') &&
        args[0].includes('Short 60')
    );
    expect(hasShortageDetail).toBe(true);
  });

  it('F15: Short is the need minus Available, never doubled and never negative', async () => {
    const base = { unit_size: 'gal', total_units_needed: 20, quantity_delivered: 0, has_shortage: true };
    await generatePickListPdf(makePickListData({
      items: [
        { ...base, product_name: 'Clethodim 2EC', quantity_remaining: 20, inventory_available: 0 },
        { ...base, product_name: 'Atrazine 4L', quantity_remaining: 12.5, inventory_available: 0 },
        // Without the page's product short, the line's own short is clamped at zero.
        { ...base, product_name: 'Old Caller', quantity_remaining: 5, inventory_available: 10 },
      ],
    }), OFF);
    expect(warningLines()).toEqual([
      'Clethodim 2EC — Need 20, Available 0 (Short 20)',
      'Atrazine 4L — Need 12.5, Available 0 (Short 12.5)',
      'Old Caller — Need 5, Available 10 (Short 0)',
    ]);
  });

  it('F15: a tier-split product warns once, with the product totals', async () => {
    const tier = { product_id: 'p-tier', product_name: 'Tier Split', unit_size: 'gal', total_units_needed: 6, quantity_delivered: 0, quantity_remaining: 6, inventory_available: 10, has_shortage: true, quantity_short: 2 };
    await generatePickListPdf(makePickListData({
      items: [tier, { ...tier }, { ...tier, product_id: 'p-other', product_name: 'Tier Split', quantity_remaining: 3, quantity_short: 3, inventory_available: 0 }],
    }), OFF);
    // Same name, different product: still its own warning.
    expect(warningLines()).toEqual([
      'Tier Split — Need 12, Available 10 (Short 2)',
      'Tier Split — Need 3, Available 0 (Short 3)',
    ]);
    // Every row of the short product is flagged, matching the warning.
    const body = (mockAutoTable.mock.calls[0][1] as { body: string[][] }).body;
    expect(body.map((r) => r[6])).toEqual(['LOW', 'LOW', 'LOW']);
  });

  it('does not render warnings section when no shortages', async () => {
    const data = makePickListData({
      items: [
        {
          product_name: 'Atrazine 4L',
          unit_size: 'Gallon',
          total_units_needed: 10,
          quantity_delivered: 0,
          quantity_remaining: 10,
          inventory_available: 100,
          has_shortage: false,
        },
      ],
    });
    await generatePickListPdf(data, OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasWarning = textCalls.some(
      (args: unknown[]) => args[0] === 'INVENTORY WARNINGS'
    );
    expect(hasWarning).toBe(false);
  });

  it('handles null inventory_available gracefully', async () => {
    const data = makePickListData({
      items: [
        {
          product_name: 'New Product',
          unit_size: null,
          total_units_needed: 10,
          quantity_delivered: 0,
          quantity_remaining: 10,
          inventory_available: null,
          has_shortage: false,
        },
      ],
    });
    const doc = await generatePickListPdf(data, OFF);
    expect(doc).toBe(mockDoc);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    const body = opts.body as string[][];
    expect(body[0][5]).toBe('N/A');
    expect(body[0][6]).toBe('N/A');
  });

  it('renders notes when provided', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasNotes = textCalls.some(
      (args: unknown[]) => args[0] === 'NOTES'
    );
    expect(hasNotes).toBe(true);
  });

  it('renders program notes', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    expect(mockDoc.splitTextToSize).toHaveBeenCalledWith(
      'Program: Spring herbicide program',
      expect.any(Number),
    );
  });

  it('renders Internal Use Only footer', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasFooter = textCalls.some(
      (args: unknown[]) =>
        String(args[0]).includes('Internal Use Only') && String(args[0]).includes('12 Main St Annapolis')
    );
    expect(hasFooter).toBe(true);
  });

  it('renders order name when provided', async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasName = textCalls.some(
      (args: unknown[]) => args[0] === 'Spring Program'
    );
    expect(hasName).toBe(true);
  });
});

// ── downloadPickListPdf ──────────────────────────────────────────────────

describe('downloadPickListPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  it('calls doc.save', async () => {
    await downloadPickListPdf(makePickListData(), OFF);
    expect(mockDoc.save).toHaveBeenCalledTimes(1);
  });

  it('filename contains the order number', async () => {
    await downloadPickListPdf(makePickListData(), OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('ORD-2026-050');
  });

  it('filename contains _pick_list', async () => {
    await downloadPickListPdf(makePickListData(), OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('_pick_list');
  });
});

// ── downloadBatchPickListPdf ─────────────────────────────────────────────

describe('downloadBatchPickListPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  it('throws on empty order list', async () => {
    await expect(downloadBatchPickListPdf([], OFF)).rejects.toThrow(
      'No orders to generate'
    );
  });

  it('generates single-page PDF for one order', async () => {
    await downloadBatchPickListPdf([makePickListData()], OFF);
    expect(mockDoc.addPage).not.toHaveBeenCalled();
    expect(mockDoc.save).toHaveBeenCalledTimes(1);
  });

  it('adds page breaks between multiple orders', async () => {
    const orders = [
      makePickListData({ order_number: 'ORD-001' }),
      makePickListData({ order_number: 'ORD-002' }),
      makePickListData({ order_number: 'ORD-003' }),
    ];
    await downloadBatchPickListPdf(orders, OFF);
    expect(mockDoc.addPage).toHaveBeenCalledTimes(2);
  });

  it('calls autoTable once per order in batch', async () => {
    const orders = [
      makePickListData({ order_number: 'ORD-001' }),
      makePickListData({ order_number: 'ORD-002' }),
    ];
    await downloadBatchPickListPdf(orders, OFF);
    expect(mockAutoTable).toHaveBeenCalledTimes(2);
  });

  it('batch filename contains count', async () => {
    const orders = [
      makePickListData({ order_number: 'ORD-001' }),
      makePickListData({ order_number: 'ORD-002' }),
      makePickListData({ order_number: 'ORD-003' }),
    ];
    await downloadBatchPickListPdf(orders, OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('batch_3');
  });

  it('saves batch PDF as .pdf file', async () => {
    const orders = [
      makePickListData({ order_number: 'ORD-001' }),
      makePickListData({ order_number: 'ORD-002' }),
    ];
    await downloadBatchPickListPdf(orders, OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toMatch(/\.pdf$/);
  });
});

// ── Manufacturer column (T1.5) ──────────────────────────────────────────

describe('pick list Manufacturer column', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  type Styles = { textColor?: unknown; fontStyle?: string };
  const tableOpts = (call = 0) => mockAutoTable.mock.calls[call][1] as unknown as {
    head: string[][]; body: string[][]; columns?: { dataKey: string }[];
    columnStyles: Record<string, { cellWidth?: unknown; overflow?: string; halign?: string }>;
    rowPageBreak?: string; didParseCell: (d: unknown) => void;
  };

  // Runs the styling hook over every body cell the way autoTable does, and returns the styles by column id.
  function styledCells(opts: ReturnType<typeof tableOpts>) {
    const ids = (opts.columns ?? []).map((c) => c.dataKey);
    return opts.body.map((row, rowIndex) => {
      const cells: Record<string, Styles> = {};
      row.forEach((_v, index) => {
        const styles: Styles = {};
        opts.didParseCell({ section: 'body', row: { index: rowIndex }, column: { index, dataKey: ids[index] }, cell: { styles } });
        cells[ids[index]] = styles;
      });
      return cells;
    });
  }

  it('on: Manufacturer sits right after Product, with the design widths', async () => {
    await generatePickListPdf(makePickListData(), ON);
    const opts = tableOpts();
    expect(opts.head).toEqual([['Product', 'Manufacturer', 'Unit', 'Ordered', 'Delivered', 'Remaining', 'Available', 'Status']]);
    expect(opts.columns?.map((c) => c.dataKey)).toEqual(['product', 'manufacturer', 'unit', 'ordered', 'delivered', 'remaining', 'available', 'status']);
    const w = Object.fromEntries(Object.entries(opts.columnStyles).map(([k, v]) => [k, v.cellWidth]));
    expect(w).toEqual({ product: 'auto', manufacturer: 90, unit: 40, ordered: 50, delivered: 52, remaining: 56, available: 52, status: 40 });
    expect(opts.rowPageBreak).toBe('avoid');
  });

  it("off: today's head and widths exactly", async () => {
    await generatePickListPdf(makePickListData(), OFF);
    const opts = tableOpts();
    expect(opts.head).toEqual([['Product', 'Unit', 'Ordered', 'Delivered', 'Remaining', 'Available', 'Status']]);
    const w = Object.fromEntries(Object.entries(opts.columnStyles).map(([k, v]) => [k, v.cellWidth]));
    expect(w).toEqual({ product: 'auto', unit: 55, ordered: 55, delivered: 60, remaining: 65, available: 60, status: 45 });
    expect(opts.rowPageBreak).toBeUndefined();
  });

  it.each([['off', OFF], ['on', ON]])('%s: Remaining and Status colours land on the Remaining and Status columns', async (_label, flag) => {
    await generatePickListPdf(makePickListData(), flag);
    const cells = styledCells(tableOpts());
    // Row 0 has stock (OK: green status, plain remaining); row 1 is short (LOW: red status, amber remaining).
    expect(cells[0].status).toEqual({ textColor: CRX_GREEN, fontStyle: 'bold' });
    expect(cells[0].remaining).toEqual({});
    expect(cells[1].status).toEqual({ textColor: RED, fontStyle: 'bold' });
    expect(cells[1].remaining).toEqual({ textColor: AMBER, fontStyle: 'bold' });
    for (const id of Object.keys(cells[1]).filter((k) => k !== 'status' && k !== 'remaining')) {
      expect(cells[1][id]).toEqual({});
    }
  });

  it("a missing manufacturer prints a blank cell, never 'null' or '-'", async () => {
    const base = makePickListData().items[0];
    await generatePickListPdf(makePickListData({
      items: [{ ...base, manufacturer: null }, { ...base }, { ...base, manufacturer: '' }],
    }), ON);
    expect(tableOpts().body.map((r) => r[1])).toEqual(['', '', '']);
  });

  it('a 60-character manufacturer wraps in its 90 pt column', async () => {
    const long = 'Loveland Products Specialty Chemical Division (fake)'.padEnd(60, 'x');
    const base = makePickListData().items[0];
    await generatePickListPdf(makePickListData({ items: [{ ...base, manufacturer: long }] }), ON);
    const opts = tableOpts();
    expect(opts.body[0][1]).toBe(long);
    expect(opts.columnStyles.manufacturer).toMatchObject({ overflow: 'linebreak', cellWidth: 90 });
  });

  it('the batch builder passes the flag to every order', async () => {
    const orders = [makePickListData({ order_number: 'ORD-001' }), makePickListData({ order_number: 'ORD-002' })];
    await downloadBatchPickListPdf(orders, ON);
    expect(tableOpts(0).head[0][1]).toBe('Manufacturer');
    expect(tableOpts(1).head[0][1]).toBe('Manufacturer');
    vi.clearAllMocks();
    await downloadBatchPickListPdf(orders, OFF);
    expect(tableOpts(0).head[0]).not.toContain('Manufacturer');
  });

  it('the single download passes the flag through', async () => {
    await downloadPickListPdf(makePickListData(), ON);
    expect(tableOpts().head[0]).toContain('Manufacturer');
  });
});

// Sol r1 MED 3: two-line manufacturer rows can push the table to the page bottom; what follows must not run off it.
describe('generatePickListPdf — blocks after the table start a new page when they do not fit', () => {
  const PAGE_H = 792;
  // Every text call made after the table, with its y, on the page it landed.
  function afterTableText() {
    return mockDoc.text.mock.calls
      .map((args: unknown[], i: number) => ({ t: args[0], y: args[2] as number, order: mockDoc.text.mock.invocationCallOrder[i] }))
      .filter((c) => c.order > mockAutoTable.mock.invocationCallOrder[0]);
  }
  beforeEach(() => {
    vi.clearAllMocks();
    mockAutoTable.mockImplementationOnce((doc: Record<string, unknown>) => {
      (doc as typeof mockDoc).lastAutoTable = { finalY: 720 };
    });
  });

  it('warnings and notes move to a new page and stay above the footer', async () => {
    await generatePickListPdf(makePickListData(), ON);
    expect(mockDoc.addPage).toHaveBeenCalled();
    const blocks = afterTableText().filter((c) => c.t === 'INVENTORY WARNINGS' || c.t === 'NOTES'
      || (typeof c.t === 'string' && c.t.includes(' — Need '))
      || String(Array.isArray(c.t) ? c.t[0] : c.t).match(/Gate code|Program:/));
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    for (const b of blocks) expect(b.y).toBeLessThan(PAGE_H - 60);
  });
});


// Sol r1 re-review B2/B3: notes taller than a page break line by line; the footer is on every page.
describe('pick PDF — long notes and a footer on every page', () => {
  const LONG = Array.from({ length: 80 }, (_, i) => `note line ${i + 1}`).join('\n');
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.splitTextToSize.mockImplementation((text: string) => text.split('\n'));
  });
  afterEach(() => { mockDoc.splitTextToSize.mockImplementation((text: string) => [text]); });

  it('80 note lines are each drawn on a page, above the footer', async () => {
    await generatePickListPdf(makePickListData({ notes: LONG, program_notes: null }), ON);
    const drawn = mockDoc.text.mock.calls
      .flatMap((args: unknown[]) => (Array.isArray(args[0]) ? (args[0] as string[]).map((t, i) => [t, (args[2] as number) + i * 12]) : [[args[0], args[2]]]))
      .filter(([t]) => typeof t === 'string' && t.startsWith('note line '));
    expect(drawn).toHaveLength(80);
    for (const [, y] of drawn) expect(y as number).toBeLessThan(792 - 60);
    expect(mockDoc.addPage.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('the footer is drawn once on every page', async () => {
    mockAutoTable.mockImplementationOnce((doc: Record<string, unknown>) => {
      (doc as typeof mockDoc).lastAutoTable = { finalY: 720 };
    });
    await generatePickListPdf(makePickListData(), ON);
    const pages = mockDoc.addPage.mock.calls.length + 1;
    expect(pages).toBeGreaterThan(1);
    const footerRules = mockDoc.line.mock.calls.filter((args: unknown[]) => args[1] === 792 - 40);
    expect(footerRules).toHaveLength(pages);
    expect(mockDoc.setPage.mock.calls.map((c: unknown[]) => c[0])).toEqual(Array.from({ length: pages }, (_, i) => i + 1));
  });
});
