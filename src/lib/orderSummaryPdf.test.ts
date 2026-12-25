// @vitest-environment jsdom
/**
 * orderSummaryPdf.test.ts — Tests for order summary PDF generation
 * Follows the same jsPDF/autoTable mock pattern as deliveryPdf.test.ts
 */

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

// Settings company details (Company Info) the PDF letterhead and footer print.
const companyInfo = vi.hoisted(() => ({
  load: vi.fn(async () => ({ name: 'Prairie Ag Co', phone: '555-0100', email: '', address: '12 Main St Annapolis, IL 62413' })),
}));
vi.mock('./companyInfoForPdf', () => ({ loadCompanyInfoForPdf: companyInfo.load }));
import type { OrderSummaryData } from './orderSummaryPdf';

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
  generateOrderSummaryPdf,
  downloadOrderSummaryPdf,
  downloadBatchOrderSummaryPdf,
} from './orderSummaryPdf';

// ── Test Data ────────────────────────────────────────────────────────────

function makeOrderSummaryData(
  overrides: Partial<OrderSummaryData> = {}
): OrderSummaryData {
  return {
    order_number: 'ORD-2026-050',
    order_name: 'Spring Program',
    order_date: '2026-03-15',
    status: 'confirmed',
    customer_po_number: 'PO-1234',
    farm_name: 'Smith Farm',
    contact_name: 'John Smith',
    phone: '555-1234',
    billing_address: '123 Farm Rd, Robinson, IL 62454',
    items: [
      { product_name: 'Atrazine 4L', quantity: 10, unit_size: 'Gallon', price_per_unit: 25.50, extended_price: 255.00 },
      { product_name: 'Roundup PowerMax', quantity: 5, unit_size: '2.5 Gallon', price_per_unit: 45.00, extended_price: 225.00 },
    ],
    total_price: 480.00,
    notes: 'Please deliver before April 1st',
    ...overrides,
  };
}

// ── generateOrderSummaryPdf ──────────────────────────────────────────────

describe('generateOrderSummaryPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  it('returns a jsPDF document', async () => {
    const doc = await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    expect(doc).toBe(mockDoc);
  });

  it('renders the company header', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    expect(mockDoc.text).toHaveBeenCalledWith(
      'PRAIRIE AG CO',
      expect.any(Number),
      expect.any(Number),
    );
  });

  it('renders ORDER SUMMARY label', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasLabel = textCalls.some(
      (args: unknown[]) => args[0] === 'ORDER SUMMARY'
    );
    expect(hasLabel).toBe(true);
  });

  it('renders the order number', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasOrd = textCalls.some(
      (args: unknown[]) => args[0] === 'ORD-2026-050'
    );
    expect(hasOrd).toBe(true);
  });

  it('renders customer name in info grid', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasCust = textCalls.some(
      (args: unknown[]) => args[0] === 'Smith Farm'
    );
    expect(hasCust).toBe(true);
  });

  it('renders contact name', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasContact = textCalls.some(
      (args: unknown[]) => args[0] === 'John Smith'
    );
    expect(hasContact).toBe(true);
  });

  it('renders customer PO number', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasPO = textCalls.some(
      (args: unknown[]) => args[0] === 'PO-1234'
    );
    expect(hasPO).toBe(true);
  });

  it('renders items table with correct headers (no cost/margin)', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    expect(mockAutoTable).toHaveBeenCalledTimes(1);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    expect(opts.head).toEqual([['Product', 'Qty', 'Unit', 'Unit Price', 'Extended']]);
  });

  it('does NOT include cost, margin, or profit columns', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    const headers = (opts.head as string[][])[0];
    expect(headers).not.toContain('Cost');
    expect(headers).not.toContain('Margin');
    expect(headers).not.toContain('Profit');
  });

  it('renders items table body with correct data', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const opts = mockAutoTable.mock.calls[0][1] as Record<string, unknown>;
    expect((opts.body as string[][])[0][0]).toBe('Atrazine 4L');
    expect((opts.body as string[][])[0][1]).toBe('10');
    expect((opts.body as string[][])[0][2]).toBe('Gallon');
  });

  it('renders TOTAL line', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasTotal = textCalls.some(
      (args: unknown[]) => args[0] === 'TOTAL'
    );
    expect(hasTotal).toBe(true);
  });

  it('renders notes when provided', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasNotes = textCalls.some(
      (args: unknown[]) => args[0] === 'NOTES'
    );
    expect(hasNotes).toBe(true);
    expect(mockDoc.splitTextToSize).toHaveBeenCalledWith(
      'Please deliver before April 1st',
      expect.any(Number),
    );
  });

  it('does not render notes section when no notes', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData({ notes: null }), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasNotes = textCalls.some(
      (args: unknown[]) => args[0] === 'NOTES'
    );
    expect(hasNotes).toBe(false);
  });

  it('renders footer with Crop RX branding', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasFooter = textCalls.some(
      (args: unknown[]) =>
        String(args[0]).includes('Thank you for your business') && String(args[0]).includes('12 Main St Annapolis')
    );
    expect(hasFooter).toBe(true);
  });

  it('handles missing contact_name gracefully', async () => {
    const doc = await generateOrderSummaryPdf(
      makeOrderSummaryData({ contact_name: null }),
      OFF,
    );
    expect(doc).toBe(mockDoc);
  });

  it('renders order name when provided', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasName = textCalls.some(
      (args: unknown[]) => args[0] === 'Spring Program'
    );
    expect(hasName).toBe(true);
  });

  it('renders billing address', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const textCalls = mockDoc.text.mock.calls;
    const hasBilling = textCalls.some(
      (args: unknown[]) => args[0] === 'BILLING ADDRESS'
    );
    expect(hasBilling).toBe(true);
  });
});

// ── downloadOrderSummaryPdf ──────────────────────────────────────────────

describe('downloadOrderSummaryPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  it('calls doc.save', async () => {
    await downloadOrderSummaryPdf(makeOrderSummaryData(), OFF);
    expect(mockDoc.save).toHaveBeenCalledTimes(1);
  });

  it('filename contains the order number', async () => {
    await downloadOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('ORD-2026-050');
  });

  it('filename contains _summary', async () => {
    await downloadOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('_summary');
  });
});

// ── downloadBatchOrderSummaryPdf ─────────────────────────────────────────

describe('downloadBatchOrderSummaryPdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  it('throws on empty order list', async () => {
    await expect(downloadBatchOrderSummaryPdf([], OFF)).rejects.toThrow(
      'No orders to generate'
    );
  });

  it('generates single-page PDF for one order', async () => {
    await downloadBatchOrderSummaryPdf([makeOrderSummaryData()], OFF);
    expect(mockDoc.addPage).not.toHaveBeenCalled();
    expect(mockDoc.save).toHaveBeenCalledTimes(1);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('ORD-2026-050');
  });

  it('adds page breaks between multiple orders', async () => {
    const orders = [
      makeOrderSummaryData({ order_number: 'ORD-001' }),
      makeOrderSummaryData({ order_number: 'ORD-002' }),
      makeOrderSummaryData({ order_number: 'ORD-003' }),
    ];
    await downloadBatchOrderSummaryPdf(orders, OFF);
    expect(mockDoc.addPage).toHaveBeenCalledTimes(2);
  });

  it('calls autoTable once per order in batch', async () => {
    const orders = [
      makeOrderSummaryData({ order_number: 'ORD-001' }),
      makeOrderSummaryData({ order_number: 'ORD-002' }),
    ];
    await downloadBatchOrderSummaryPdf(orders, OFF);
    expect(mockAutoTable).toHaveBeenCalledTimes(2);
  });

  it('batch filename contains count', async () => {
    const orders = [
      makeOrderSummaryData({ order_number: 'ORD-001' }),
      makeOrderSummaryData({ order_number: 'ORD-002' }),
      makeOrderSummaryData({ order_number: 'ORD-003' }),
    ];
    await downloadBatchOrderSummaryPdf(orders, OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toContain('batch_3');
  });

  it('saves batch PDF as .pdf file', async () => {
    const orders = [
      makeOrderSummaryData({ order_number: 'ORD-001' }),
      makeOrderSummaryData({ order_number: 'ORD-002' }),
    ];
    await downloadBatchOrderSummaryPdf(orders, OFF);
    const saveName = mockDoc.save.mock.calls[0][0] as string;
    expect(saveName).toMatch(/\.pdf$/);
  });
});

// ── Manufacturer column (T1.5) ──────────────────────────────────────────

describe('order summary Manufacturer column', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.lastAutoTable = { finalY: 400 };
  });

  const tableOpts = (call = 0) => mockAutoTable.mock.calls[call][1] as unknown as {
    head: string[][]; body: string[][]; columns?: { dataKey: string }[];
    columnStyles: Record<string, { cellWidth?: unknown; overflow?: string; halign?: string }>;
    rowPageBreak?: string;
  };
  const LONG = 'Loveland Products Specialty Chemical Division (fake)'.padEnd(60, 'x');

  it('on: Manufacturer sits right after Product, with the design widths', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData({
      items: [{ product_name: 'Glyphosate 5.5', manufacturer: 'Albaugh', quantity: 100, unit_size: 'gal', price_per_unit: 4.1, extended_price: 410 }],
    }), ON);
    const opts = tableOpts();
    expect(opts.head).toEqual([['Product', 'Manufacturer', 'Qty', 'Unit', 'Unit Price', 'Extended']]);
    expect(opts.body[0].slice(0, 2)).toEqual(['Glyphosate 5.5', 'Albaugh']);
    expect(opts.columns?.map((c) => c.dataKey)).toEqual(['product', 'manufacturer', 'qty', 'unit', 'unit_price', 'extended']);
    const w = Object.fromEntries(Object.entries(opts.columnStyles).map(([k, v]) => [k, v.cellWidth]));
    expect(w).toEqual({ product: 'auto', manufacturer: 110, qty: 50, unit: 50, unit_price: 75, extended: 80 });
    expect(opts.rowPageBreak).toBe('avoid');
  });

  it("off: today's head, columns and widths exactly", async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData(), OFF);
    const opts = tableOpts();
    expect(opts.head).toEqual([['Product', 'Qty', 'Unit', 'Unit Price', 'Extended']]);
    expect(opts.body[0]).toHaveLength(5);
    const w = Object.fromEntries(Object.entries(opts.columnStyles).map(([k, v]) => [k, v.cellWidth]));
    expect(w).toEqual({ product: 'auto', qty: 50, unit: 60, unit_price: 80, extended: 80 });
    expect(opts.rowPageBreak).toBeUndefined();
  });

  it("a missing manufacturer prints a blank cell, never 'null' or '-'", async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData({
      items: [
        { product_name: 'A', manufacturer: null, quantity: 1, unit_size: 'gal', price_per_unit: 1, extended_price: 1 },
        { product_name: 'B', quantity: 1, unit_size: 'gal', price_per_unit: 1, extended_price: 1 },
        { product_name: 'C', manufacturer: '', quantity: 1, unit_size: 'gal', price_per_unit: 1, extended_price: 1 },
      ],
    }), ON);
    expect(tableOpts().body.map((r) => r[1])).toEqual(['', '', '']);
  });

  it('a 60-character manufacturer wraps in its 110 pt column', async () => {
    expect(LONG).toHaveLength(60);
    await generateOrderSummaryPdf(makeOrderSummaryData({
      items: [{ product_name: 'Clethodim 2EC', manufacturer: LONG, quantity: 50, unit_size: 'gal', price_per_unit: 7.25, extended_price: 362.5 }],
    }), ON);
    const opts = tableOpts();
    expect(opts.body[0][1]).toBe(LONG);
    expect(opts.columnStyles.manufacturer).toMatchObject({ overflow: 'linebreak', cellWidth: 110 });
  });

  it('the batch builder passes the flag to every order', async () => {
    const orders = [makeOrderSummaryData({ order_number: 'ORD-001' }), makeOrderSummaryData({ order_number: 'ORD-002' })];
    await downloadBatchOrderSummaryPdf(orders, ON);
    expect(tableOpts(0).head[0][1]).toBe('Manufacturer');
    expect(tableOpts(1).head[0][1]).toBe('Manufacturer');
    vi.clearAllMocks();
    await downloadBatchOrderSummaryPdf(orders, OFF);
    expect(tableOpts(0).head[0]).not.toContain('Manufacturer');
    expect(tableOpts(1).head[0]).not.toContain('Manufacturer');
  });

  it('the single download passes the flag through', async () => {
    await downloadOrderSummaryPdf(makeOrderSummaryData(), ON);
    expect(tableOpts().head[0]).toContain('Manufacturer');
  });
});

// Sol r1 MED 3: the total and notes after a table that ends at the page bottom move to a new page.
describe('generateOrderSummaryPdf — notes after a full table start a new page', () => {
  it('the total and notes stay above the footer', async () => {
    vi.clearAllMocks();
    mockAutoTable.mockImplementationOnce((doc: Record<string, unknown>) => {
      (doc as typeof mockDoc).lastAutoTable = { finalY: 730 };
    });
    await generateOrderSummaryPdf(makeOrderSummaryData(), ON);
    expect(mockDoc.addPage).toHaveBeenCalled();
    const after = mockDoc.text.mock.calls
      .map((args: unknown[], i: number) => ({ t: args[0], y: args[2] as number, order: mockDoc.text.mock.invocationCallOrder[i] }))
      .filter((c) => c.order > mockAutoTable.mock.invocationCallOrder[0])
      .filter((c) => c.t === 'TOTAL' || c.t === 'NOTES' || String(Array.isArray(c.t) ? c.t[0] : c.t).includes('April'));
    expect(after).toHaveLength(3);
    for (const c of after) expect(c.y).toBeLessThan(792 - 60);
  });
});


// Sol r1 re-review B2/B3: notes taller than a page break line by line; the footer is on every page.
describe('summary PDF — long notes and a footer on every page', () => {
  const LONG = Array.from({ length: 80 }, (_, i) => `note line ${i + 1}`).join('\n');
  beforeEach(() => {
    vi.clearAllMocks();
    mockDoc.splitTextToSize.mockImplementation((text: string) => text.split('\n'));
  });
  afterEach(() => { mockDoc.splitTextToSize.mockImplementation((text: string) => [text]); });

  it('80 note lines are each drawn on a page, above the footer', async () => {
    await generateOrderSummaryPdf(makeOrderSummaryData({ notes: LONG }), ON);
    const drawn = mockDoc.text.mock.calls
      .flatMap((args: unknown[]) => (Array.isArray(args[0]) ? (args[0] as string[]).map((t, i) => [t, (args[2] as number) + i * 12]) : [[args[0], args[2]]]))
      .filter(([t]) => typeof t === 'string' && t.startsWith('note line '));
    expect(drawn).toHaveLength(80);
    for (const [, y] of drawn) expect(y as number).toBeLessThan(792 - 60);
    expect(mockDoc.addPage.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('the footer is drawn once on every page', async () => {
    mockAutoTable.mockImplementationOnce((doc: Record<string, unknown>) => {
      (doc as typeof mockDoc).lastAutoTable = { finalY: 730 };
    });
    await generateOrderSummaryPdf(makeOrderSummaryData(), ON);
    const pages = mockDoc.addPage.mock.calls.length + 1;
    expect(pages).toBeGreaterThan(1);
    const footerRules = mockDoc.line.mock.calls.filter((args: unknown[]) => args[1] === 792 - 40);
    expect(footerRules).toHaveLength(pages);
    expect(mockDoc.setPage.mock.calls.map((c: unknown[]) => c[0])).toEqual(Array.from({ length: pages }, (_, i) => i + 1));
  });
});
