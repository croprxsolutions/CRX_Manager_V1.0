import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCsvRecords } from '../components/products/bulkProductImportSafety';
import type { ReportPdfOptions } from '../lib/reportPdf';

const {
  mockApplyPricing,
  mockApprovePricing,
  mockExportPricing,
  mockGeneratePricing,
  mockMsrpIds,
  mockMsrpRows,
  mockParsePricing,
  mockPreviewPricing,
  mockProducts,
  mockProductUpdate,
  mockRefusalReason,
  mockRole,
  mockToast,
  pricingWorkbookFileLimit,
  pricingWorkbookRowLimit,
} = vi.hoisted(() => ({
  mockApplyPricing: vi.fn(),
  mockApprovePricing: vi.fn(),
  mockExportPricing: vi.fn(),
  mockGeneratePricing: vi.fn(),
  mockMsrpIds: vi.fn(),
  mockMsrpRows: [] as Array<{ id: string; msrp_cents: number | null }>,
  mockParsePricing: vi.fn(),
  mockPreviewPricing: vi.fn(),
  mockProducts: [] as Array<Record<string, unknown>>,
  mockProductUpdate: vi.fn(),
  mockRefusalReason: vi.fn(),
  mockRole: { current: 'admin' },
  mockToast: vi.fn(),
  pricingWorkbookFileLimit: 10 * 1024 * 1024,
  pricingWorkbookRowLimit: 1,
}));

const product = {
  id: '11111111-1111-4111-8111-111111111111',
  product_name: 'Inline Pricing Product',
  sku: 'INLINE-001',
  category: 'Herbicide',
  vendor: 'Test Supplier',
  current_cost: 50,
  msrp_cents: 123456,
  tier1_margin: 0.2,
  tier2_margin: 0.15,
  tier3_margin: 0.1,
  tier1_price: 62.5,
  tier2_price: 58.82,
  tier3_price: 55.56,
  tier1_price_per_acre: null,
  tier2_price_per_acre: null,
  tier3_price_per_acre: null,
  pricing_version: 7,
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function chainable(resolveWith: unknown) {
  const builder: Record<string, unknown> = {};
  const self = () => builder;
  for (const method of [
    'select', 'insert', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte',
    'like', 'ilike', 'is', 'in', 'or', 'not', 'match', 'order', 'limit', 'range',
    'single', 'maybeSingle', 'csv', 'explain',
  ]) {
    builder[method] = vi.fn(self);
  }
  builder.update = mockProductUpdate.mockImplementation(self);
  builder.then = vi.fn((resolve: (value: unknown) => void) => {
    Promise.resolve(resolveWith).then(resolve);
  });
  return builder;
}

vi.mock('../components/products/TypedBrandReview', () => ({ default: () => null }));
vi.mock('../components/deliveries/DeliveriesMissingBrands', () => ({ default: () => null }));
vi.mock('../lib/db', () => ({
  supabase: {
    from: vi.fn(() => {
      const query = chainable({ data: mockProducts, error: null });
      const msrpQuery = chainable({ data: mockMsrpRows, count: mockMsrpRows.length, error: null });
      msrpQuery.in = mockMsrpIds.mockReturnValue(msrpQuery);
      query.select = vi.fn((columns) => columns === 'id, msrp_cents' ? msrpQuery : query);
      return query;
    }),
  },
  sanitizeError: (error: unknown) => error instanceof Error ? error.message : String(error),
  checkMutationResult: vi.fn(),
}));

vi.mock('../lib/productPricing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/productPricing')>();
  return {
    ...actual,
    previewProductPricingChanges: mockPreviewPricing,
    approvePricingChangeSet: mockApprovePricing,
    applyProductPricingChangeSet: mockApplyPricing,
    createPricingWorkbookExport: mockExportPricing,
    getPricingWorkbookExportRefusalReason: mockRefusalReason,
  };
});

vi.mock('../lib/supplierPricing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/supplierPricing')>(),
  getSupplierMarketEvidence: vi.fn(async () => []),
}));

vi.mock('../lib/productPricingSupplierEvidenceWorkbook', () => ({
  generateProductPricingWorkbookWithSupplierEvidence: mockGeneratePricing,
  parseProductPricingWorkbookWithSupplierEvidence: mockParsePricing,
}));

vi.mock('../lib/productPricingWorkbook', async () => {
  const actual = await vi.importActual<typeof import('../lib/productPricingWorkbook')>('../lib/productPricingWorkbook');
  return {
    generateProductPricingWorkbook: vi.fn(),
    MAX_PRICING_WORKBOOK_FILE_BYTES: pricingWorkbookFileLimit,
    MAX_PRICING_WORKBOOK_ROWS: pricingWorkbookRowLimit,
    parseProductPricingWorkbook: mockParsePricing,
    groupedUseTimingRefusal: () => null,
    priceSheetExpiredText: actual.priceSheetExpiredText,
    priceSheetRefusalText: actual.priceSheetRefusalText,
    isPriceSheetRefusal: actual.isPriceSheetRefusal,
    priceSheetReasonText: actual.priceSheetReasonText,
  };
});

vi.mock('../components/ui/EditableDataTable', () => ({
  default: function MockEditableDataTable({ data, onSave, filters, columns, searchPlaceholder, searchMatcher, onSearchChange }: {
    data: typeof product[];
    searchPlaceholder?: string;
    searchMatcher?: (row: typeof product, search: string) => boolean;
    onSearchChange?: (search: string) => void;
    onSave: (changes: Map<string, Record<string, unknown>>) => Promise<void | boolean>;
    filters?: ReactNode;
    columns: Array<{
      key: string;
      editRender?: (
        row: typeof product,
        getCellValue: (key: string) => unknown,
        setCellValue: (key: string, value: unknown) => void,
      ) => ReactNode;
    }>;
  }) {
    const [dirty, setDirty] = useState<Record<string, unknown>>({});
    // Like the real table, the search box is the table's own state, reported through onSearchChange.
    const [search, setSearch] = useState('');
    useEffect(() => { onSearchChange?.(search); }, [onSearchChange, search]);
    const shown = data.filter((item) => !search || searchMatcher?.(item, search)).length;
    const row = data[0];
    const getCellValue = (key: string): unknown => key in dirty ? dirty[key] : row[key as keyof typeof product];
    const setCellValue = (key: string, value: unknown) => setDirty((current) => ({ ...current, [key]: value }));
    return <>
      {filters}
      <input placeholder={searchPlaceholder} value={search} onChange={(event) => setSearch(event.target.value)} />
      <p>Table shows {shown} rows</p>
      {row && columns.filter((column) => ['pricing_mode', 'tier1_price', 'tier2_price', 'tier3_price'].includes(column.key))
        .map((column) => <div key={column.key}>{column.editRender?.(row, getCellValue, setCellValue)}</div>)}
      <button
        disabled={data.length === 0}
        onClick={() => void onSave(new Map([[data[0].id, { ...dirty, current_cost: String(data[0].current_cost) }]])).catch(() => {})}
      >
        Test default pricing save
      </button>
      <button disabled={data.length === 0} onClick={() => void onSave(new Map([[
        data[0].id, { product_name: '  Trimmed Name  ', vendor: '', category: '' },
      ]])).catch(() => {})}>Test detail normalization</button>
      <button disabled={data.length === 0} onClick={() => void onSave(new Map([[
        data[0].id, { product_name: '   ' },
      ]])).catch(() => {})}>Test blank detail name</button>
      <button disabled={data.length === 0} onClick={() => void onSave(new Map([[
        data[0].id, { category: 'Foliar Fertilizer' },
      ]])).catch(() => {})}>Test timing category change</button>
      <button
        disabled={data.length === 0}
        onClick={() => void onSave(new Map([[
          data[0].id,
          {
            pricing_mode: 'margin_driven',
            current_cost: '90071992547409.91',
            tier1_margin_percent: '20',
            tier2_margin_percent: '15',
            tier3_margin_percent: '10',
          },
        ]]))}
      >
        Test inline pricing save
      </button>
      {['.5', '100', '1e1', ''].map((margin) => (
        <button key={margin} disabled={data.length === 0} onClick={() => void onSave(new Map([[
          data[0].id,
          {
            pricing_mode: 'margin_driven',
            current_cost: '50',
            tier1_margin_percent: margin,
            tier2_margin_percent: '15',
            tier3_margin_percent: '10',
          },
        ]])).catch(() => {})}>
          Test invalid margin {margin || 'empty'}
        </button>
      ))}
      {[null, ''].map((cost, index) => (
        <button key={index} disabled={data.length === 0} onClick={() => void onSave(new Map([[
          data[0].id, { pricing_mode: 'price_driven', current_cost: cost },
        ]])).catch(() => {})}>
          Test cleared cost {index}
        </button>
      ))}
    </>;
  },
}));

vi.mock('../components/products/BulkProductImport', () => ({ default: () => null }));
vi.mock('../components/products/ProductSetupWorkbookModal', () => ({ default: () => null }));
vi.mock('../components/customers/CustomerSearchPicker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/customers/CustomerSearchPicker')>()),
  default: ({ onSelect }: { onSelect: (value: { id: string; farm_name: string; assigned_tier: number }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'customer-1', farm_name: 'Test Farm', assigned_tier: 2 })}>
      Select Test Farm
    </button>
  ),
}));
vi.mock('../lib/reportPdf', () => ({ downloadReportPdf: vi.fn() }));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

// Admin cost comes from get_admin_cost_fields; the fixtures already carry it, so pass rows through.
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/costFields')>()),
  withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: mockRole.current,
    profile: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', full_name: 'Test Admin' },
  }),
}));

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../components/products/ProductsMobileList', async () => {
  const actual = await vi.importActual<typeof import('../components/products/ProductsMobileList')>(
    '../components/products/ProductsMobileList',
  );
  return {
    ...actual,
    default: ({ products, onChangePrice }: { products: typeof product[]; onChangePrice?: (row: typeof product) => void }) => (
      onChangePrice && products[0]
        ? <button onClick={() => onChangePrice(products[0])}>Test change price</button>
        : null
    ),
  };
});
vi.mock('../lib/productParents', () => ({ getProductParents: async () => [], searchProductParents: async () => [] }));
vi.mock('../lib/productSetup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/productSetup')>()),
  listProductCategories: async () => [
    { name: 'Herbicide', is_active: true, sort_order: 10 },
    { name: 'Seed', is_active: true, sort_order: 20 },
  ],
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

import Products from './Products';
import { downloadReportPdf } from '../lib/reportPdf';

function readCsv(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/** The preview beforeEach installs, read back without counting as a call. */
async function inlinePreview(): Promise<Record<string, unknown>> {
  const value = await (mockPreviewPricing as unknown as () => Promise<Record<string, unknown>>)();
  mockPreviewPricing.mockClear();
  return value;
}

describe('Products governed inline pricing flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRole.current = 'admin';
    // Until a test names a reason, the database finds none and the original wording stays.
    mockRefusalReason.mockResolvedValue('NONE');
    mockProducts.splice(0, mockProducts.length, product);
    mockMsrpRows.splice(0, mockMsrpRows.length, { id: product.id, msrp_cents: 7305 });
    mockPreviewPricing.mockResolvedValue({
      change_set_id: '22222222-2222-4222-8222-222222222222',
      request_fingerprint: 'inline-fingerprint',
      source: 'products_inline',
      status: 'previewed',
      expires_at: '2026-07-16T23:00:00Z',
      submitted_row_count: 1,
      ready_count: 1,
      unchanged_count: 0,
      conflict_count: 0,
      invalid_count: 0,
      apply_allowed: true,
      rows: [{
        sequence: 1,
        product_id: product.id,
        submitted_row: { product_name: product.product_name, sku: product.sku },
        row_status: 'ready',
        error_code: null,
        effect: {
          product_id: product.id,
          product_name: product.product_name,
          sku: product.sku,
          pricing_mode: 'margin_driven',
          before: {
            cost: '50.00', cost_cents: 5000,
            tier1_margin_percent: '20', tier1_margin: 0.2, tier1_price: '62.50', tier1_price_cents: 6250,
            tier2_margin_percent: '15', tier2_margin: 0.15, tier2_price: '58.82', tier2_price_cents: 5882,
            tier3_margin_percent: '10', tier3_margin: 0.1, tier3_price: '55.56', tier3_price_cents: 5556,
          },
          cost: '55.00', cost_cents: 5500,
          tier1_margin_percent: '20', tier1_margin: 0.2, tier1_price: '68.75', tier1_price_cents: 6875,
          tier2_margin_percent: '15', tier2_margin: 0.15, tier2_price: '64.71', tier2_price_cents: 6471,
          tier3_margin_percent: '10', tier3_margin: 0.1, tier3_price: '61.11', tier3_price_cents: 6111,
        },
      }],
      warnings: [],
    });
    mockApprovePricing.mockResolvedValue(undefined);
    mockApplyPricing.mockResolvedValue({
      change_set_id: '22222222-2222-4222-8222-222222222222',
      status: 'applied',
      applied_count: 1,
      rows: [],
    });
  });

  it('trims an inline name, saves a blank category as NULL and never sends the vendor', async () => {
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test detail normalization' }));
    await waitFor(() => expect(mockProductUpdate).toHaveBeenCalledWith(expect.objectContaining({
      product_name: 'Trimmed Name', category: null,
    })));
    // The vendor is a copy of the preferred vendor (WP-PM-15b); it changes only on the product page.
    expect(mockProductUpdate.mock.calls[0][0]).not.toHaveProperty('vendor');
  });

  it('refuses an inline blank name before an update', async () => {
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test blank detail name' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Enter a product name before saving.'));
    expect(mockProductUpdate).not.toHaveBeenCalled();
  });

  it('refuses a list category change when the product has saved timings', async () => {
    mockProducts.splice(0, 1, { ...product, use_timings: ['pre_emerge_corn'] });
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test timing category change' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error', 'This product has use timings. Change its category on the product page.',
    ));
    expect(mockProductUpdate).not.toHaveBeenCalled();
  });

  it('opens saved prices for editing and saves price-driven without a manual mode choice', async () => {
    render(<Products />);
    const mode = await screen.findByLabelText(`Pricing mode for ${product.product_name}`);
    expect(mode).toHaveValue('price_driven');
    expect(screen.queryByRole('option', { name: 'Choose a mode' })).not.toBeInTheDocument();
    for (const tier of [1, 2, 3]) {
      expect(screen.getByLabelText(`Tier ${tier} price for ${product.product_name}`)).toBeEnabled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Test default pricing save' }));
    fireEvent.change(await screen.findByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Supplier list' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Review saved prices' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledWith(expect.objectContaining({
      rows: [expect.objectContaining({
        pricing_mode: 'price_driven',
        tier1_price: '62.5',
        tier2_price: '58.82',
        tier3_price: '55.56',
      })],
    })));
  });

  it.each(['.5', '100', '1e1', ''])('refuses invalid margin %s before the reason dialog', async (margin) => {
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: `Test invalid margin ${margin || 'empty'}` }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error', `Enter each net margin for ${product.product_name} as a plain number below 100.`,
    ));
    expect(screen.queryByLabelText('Source')).not.toBeInTheDocument();
    expect(mockPreviewPricing).not.toHaveBeenCalled();
  });

  it('opens a margins-only row in margin-driven mode', async () => {
    mockProducts.splice(0, 1, { ...product, tier1_price: null, tier2_price: null, tier3_price: null });
    render(<Products />);
    expect(await screen.findByLabelText(`Pricing mode for ${product.product_name}`)).toHaveValue('margin_driven');
    for (const tier of [1, 2, 3]) {
      expect(screen.getByLabelText(`Tier ${tier} net margin percent for ${product.product_name}`)).toBeEnabled();
    }
  });

  it.each([0, 1])('refuses a cleared cost value %s instead of using the stored cost', async (index) => {
    render(<Products />);
    await screen.findByRole('button', { name: `Test cleared cost ${index}` });
    fireEvent.click(screen.getByRole('button', { name: `Test cleared cost ${index}` }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', `Enter a cost for ${product.product_name}.`));
    expect(mockPreviewPricing).not.toHaveBeenCalled();
  });

  it('keeps an unpriced row unselected and refuses its save', async () => {
    mockProducts.splice(0, 1, {
      ...product,
      tier1_price: null, tier2_price: null, tier3_price: null,
      tier1_margin: null, tier2_margin: null, tier3_margin: null,
    });
    render(<Products />);
    expect(await screen.findByLabelText(`Pricing mode for ${product.product_name}`)).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Choose a mode' })).toBeInTheDocument();
    expect(screen.getAllByText('Select a pricing mode')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Test default pricing save' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error', `Choose margin-driven or price-driven for ${product.product_name}.`,
    ));
    expect(mockPreviewPricing).not.toHaveBeenCalled();
  });

  it('sends a quick price change through the source, preview, approval and apply, never a direct update', async () => {
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test change price' }));
    expect(screen.getByLabelText('Tier 2 price')).toHaveValue('58.82');
    fireEvent.change(screen.getByLabelText('Tier 2 price'), { target: { value: '60.10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review Price Change' }));

    const preview = await screen.findByRole('button', { name: 'Preview changes' });
    expect(screen.queryByRole('button', { name: 'Review Price Change' })).not.toBeInTheDocument();
    expect(mockPreviewPricing).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Helena list' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Matching a bid' } });
    fireEvent.click(preview);

    await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledWith(expect.objectContaining({
      source: 'products_inline',
      rows: [{
        product_id: product.id,
        product_name: product.product_name,
        sku: product.sku,
        row_version: 7,
        pricing_mode: 'price_driven',
        new_cost: '50',
        tier1_price: '62.5',
        tier2_price: '60.10',
        tier3_price: '55.56',
        change_reason: 'Matching a bid',
        price_source: 'Helena list',
      }],
    })));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply approved changes' }));
    await waitFor(() => expect(mockApplyPricing).toHaveBeenCalled());
    expect(mockApprovePricing.mock.invocationCallOrder[0]).toBeLessThan(mockApplyPricing.mock.invocationCallOrder[0]);
    expect(mockProductUpdate).not.toHaveBeenCalled();
  });

  it('keeps the quick price change open when the row is refused', async () => {
    mockProducts.splice(0, mockProducts.length, { ...product, pricing_version: 0 });
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test change price' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review Price Change' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('pricing version')));
    expect(screen.getByRole('button', { name: 'Review Price Change' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview changes' })).not.toBeInTheDocument();
  });

  it('offers the quick price change to admins only', async () => {
    mockRole.current = 'sales_rep';
    render(<Products />);
    await screen.findByRole('button', { name: 'Test inline pricing save' });
    expect(screen.queryByRole('button', { name: 'Test change price' })).not.toBeInTheDocument();
  });

  it('previews and applies inline pricing without a direct products update', async () => {
    render(<Products />);
    const saveButton = await screen.findByRole('button', { name: 'Test inline pricing save' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    // The source and reason are asked first; nothing is previewed until both are given.
    const preview = await screen.findByRole('button', { name: 'Preview changes' });
    expect(preview).toBeDisabled();
    expect(mockPreviewPricing).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Helena list Oct 2026' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Supplier raised cost' } });
    fireEvent.click(preview);

    await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledWith(expect.objectContaining({
      source: 'products_inline',
      performedBy: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      idempotencyKey: expect.any(String),
      rows: [{
        product_id: product.id,
        product_name: product.product_name,
        sku: product.sku,
        row_version: 7,
        pricing_mode: 'margin_driven',
        new_cost: '90071992547409.91',
        tier1_margin_percent: '20',
        tier2_margin_percent: '15',
        tier3_margin_percent: '10',
        change_reason: 'Supplier raised cost',
        price_source: 'Helena list Oct 2026',
      }],
    })));

    expect(await screen.findByText(product.product_name)).toBeTruthy();
    expect(screen.getByText('$50.00')).toBeTruthy();
    expect(screen.getByText('$55.00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apply approved changes' }));

    // Approved first (no warnings, no file for an inline edit), then applied.
    await waitFor(() => expect(mockApprovePricing).toHaveBeenCalledWith({
      changeSetId: '22222222-2222-4222-8222-222222222222',
      requestFingerprint: 'inline-fingerprint',
      acknowledgements: [],
      sourceFile: null,
      performedBy: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      idempotencyKey: expect.any(String),
    }));
    await waitFor(() => expect(mockApplyPricing).toHaveBeenCalledWith(expect.objectContaining({
      changeSetId: '22222222-2222-4222-8222-222222222222',
      requestFingerprint: 'inline-fingerprint',
      performedBy: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      idempotencyKey: expect.any(String),
    })));
    expect(mockApprovePricing.mock.invocationCallOrder[0]).toBeLessThan(mockApplyPricing.mock.invocationCallOrder[0]);
    expect(mockProductUpdate).not.toHaveBeenCalled();
  });

  it('keeps apply locked until every warning has a reason, then sends exactly those acknowledgements', async () => {
    mockPreviewPricing.mockResolvedValue({
      ...(await inlinePreview()),
      warnings: [{
        product_id: product.id,
        warning_codes: ['COST_MOVE_OVER_10_PERCENT', 'OPEN_SENT_QUOTE'],
        details: {
          cost_before_cents: 5000n, cost_after_cents: 5500n, margin_floor: null, tiers: [],
          open_quote_count: 1, open_quote_numbers: ['Q-1001'],
        },
      }],
    });
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test inline pricing save' }));
    fireEvent.change(await screen.findByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Helena list' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Cost up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));

    const apply = await screen.findByRole('button', { name: 'Apply approved changes' });
    expect(screen.getByText('Cost moves more than 10%')).toBeTruthy();
    expect(screen.getByText(/1 quote \(Q-1001\)/)).toBeTruthy();
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByLabelText(`Reason for ${product.product_name}`), { target: { value: '  ' } });
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByLabelText(`Reason for ${product.product_name}`), { target: { value: ' Supplier letter, quote re-sent ' } });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    await waitFor(() => expect(mockApprovePricing).toHaveBeenCalledWith(expect.objectContaining({
      acknowledgements: [{
        product_id: product.id,
        warning_codes: ['COST_MOVE_OVER_10_PERCENT', 'OPEN_SENT_QUOTE'],
        reason: 'Supplier letter, quote re-sent',
      }],
    })));
    await waitFor(() => expect(mockApplyPricing).toHaveBeenCalled());
  });

  it('retries a failed preview with the same key, but a changed reason gets a new one', async () => {
    mockPreviewPricing.mockRejectedValueOnce(new Error('network timeout')).mockRejectedValueOnce(new Error('network timeout'));
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test inline pricing save' }));
    fireEvent.change(await screen.findByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Helena list' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Cost up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Preview changes' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Preview changes' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Cost up 10%' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledTimes(3));

    const keys = mockPreviewPricing.mock.calls.map(([args]) => (args as { idempotencyKey: string }).idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('retries an apply whose answer was lost with the same approval and apply keys', async () => {
    // The first apply committed but its answer never arrived; the retry must replay both steps.
    mockApplyPricing.mockRejectedValueOnce(new Error('network timeout'));
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test inline pricing save' }));
    fireEvent.change(await screen.findByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Helena list' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Cost up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    const apply = await screen.findByRole('button', { name: 'Apply approved changes' });
    fireEvent.click(apply);
    await waitFor(() => expect(mockApplyPricing).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply approved changes' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Apply approved changes' }));
    await waitFor(() => expect(mockApplyPricing).toHaveBeenCalledTimes(2));

    const approveKeys = mockApprovePricing.mock.calls.map(([args]) => (args as { idempotencyKey: string }).idempotencyKey);
    const applyKeys = mockApplyPricing.mock.calls.map(([args]) => (args as { idempotencyKey: string }).idempotencyKey);
    expect(approveKeys).toHaveLength(2);
    expect(approveKeys[1]).toBe(approveKeys[0]);
    expect(applyKeys[1]).toBe(applyKeys[0]);
  });

  it('does not apply when the approval is refused, and says why', async () => {
    mockApprovePricing.mockRejectedValue(new Error('PRICING_WARNINGS_CHANGED: preview it again'));
    render(<Products />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test inline pricing save' }));
    fireEvent.change(await screen.findByLabelText('Source'), { target: { value: 'Other' } });
    fireEvent.change(screen.getByLabelText(/Source detail/), { target: { value: 'Helena list' } });
    fireEvent.change(screen.getByLabelText('Reason for the change'), { target: { value: 'Cost up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply approved changes' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'PRICING_WARNINGS_CHANGED: preview it again'));
    expect(mockApplyPricing).not.toHaveBeenCalled();
  });

  it('names the uploaded price sheet (file name and SHA-256) in a workbook approval', async () => {
    mockParsePricing.mockResolvedValue({ exportId: 'export-1', rows: [] });
    mockPreviewPricing.mockResolvedValue({ ...(await inlinePreview()), source: 'pricing_worksheet' });
    const { container } = render(<Products />);
    await screen.findByRole('button', { name: 'Review Pricing File' });
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!;
    const file = new File(['abc'], 'october-prices.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply approved changes' }));

    await waitFor(() => expect(mockApprovePricing).toHaveBeenCalledWith(expect.objectContaining({
      sourceFile: {
        name: 'october-prices.xlsx',
        sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      },
    })));
  });

  it('lets the server refuse an expired price sheet, then says it expired', async () => {
    mockParsePricing.mockResolvedValue({ exportId: 'export-1', expiresAt: '2020-01-01T00:00:00+00:00', rows: [] });
    mockPreviewPricing.mockRejectedValue({ message: 'WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED' });
    const { container } = render(<Products />);
    await screen.findByRole('button', { name: 'Review Pricing File' });
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!;
    fireEvent.change(input, { target: { files: [new File(['abc'], 'old.xlsx')] } });

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'No prices were changed. This price sheet expired (sheets last 7 days). Download a fresh one',
    ));
    // The browser clock only picks the wording; the server decides whether the sheet is refused.
    expect(mockPreviewPricing).toHaveBeenCalledTimes(1);
  });

  it('says a current price sheet the server refuses was already applied or belongs to another user', async () => {
    mockParsePricing.mockResolvedValue({ exportId: 'export-1', expiresAt: '2999-01-01T00:00:00+00:00', rows: [] });
    mockPreviewPricing.mockRejectedValue({ message: 'WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED' });
    const { container } = render(<Products />);
    await screen.findByRole('button', { name: 'Review Pricing File' });
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!;
    fireEvent.change(input, { target: { files: [new File(['abc'], 'used.xlsx')] } });

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'No prices were changed. This price sheet was already applied, was downloaded by another user, or came from an older template. Download a fresh one',
    ));
  });

  describe('the database names the one refusal reason', () => {
    const USED = 'No prices were changed. This price sheet was already applied, was downloaded by another user, or came from an older template. Download a fresh one';
    const upload = async (container: HTMLElement, name = 'sheet.xlsx') => {
      await screen.findByRole('button', { name: 'Review Pricing File' });
      const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!;
      fireEvent.change(input, { target: { files: [new File(['abc'], name)] } });
    };

    beforeEach(() => {
      mockParsePricing.mockResolvedValue({ exportId: 'export-1', expiresAt: '2999-01-01T00:00:00+00:00', rows: [] });
    });

    it.each([
      ['WORKBOOK_V2_EXPORT_REQUIRED', 'ALREADY_APPLIED', /already used; each product's Sell Price History, Cost History or Change History shows what it changed/],
      ['WORKBOOK_EXPORT_INVALID_OR_EXPIRED', 'DOWNLOADED_BY_OTHER_USER', /Another user downloaded this price sheet/],
      ['WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED', 'OLD_TEMPLATE', /older template/],
      ['WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED', 'EXPIRED', /expired \(sheets last 7 days\)/],
      ['WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED', 'EXPORT_NOT_FOUND', /no record of this price sheet/],
    ])('after %s, shows the sentence for %s', async (code, reason, sentence) => {
      mockPreviewPricing.mockRejectedValue({ message: code });
      mockRefusalReason.mockResolvedValue(reason);
      const { container } = render(<Products />);
      await upload(container);

      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(sentence)));
      expect(mockRefusalReason).toHaveBeenCalledExactlyOnceWith('export-1');
      expect(mockToast).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['NONE', () => mockRefusalReason.mockResolvedValue('NONE')],
      ['an unknown code', () => mockRefusalReason.mockResolvedValue('SOMETHING_NEW')],
      ['a failed lookup', () => mockRefusalReason.mockRejectedValue(new Error('ADMIN_REQUIRED'))],
    ])('keeps the original message on %s', async (_label, arrange) => {
      mockPreviewPricing.mockRejectedValue({ message: 'WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED' });
      arrange();
      const { container } = render(<Products />);
      await upload(container);

      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', USED));
      expect(mockRefusalReason).toHaveBeenCalledTimes(1);
    });

    it('never asks after an unreadable sheet or a permission refusal', async () => {
      mockParsePricing.mockRejectedValueOnce(new Error('WORKBOOK_V2_EXPORT_REQUIRED'));
      const { container } = render(<Products />);
      await upload(container, 'broken.xlsx');
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'WORKBOOK_V2_EXPORT_REQUIRED'));

      mockPreviewPricing.mockRejectedValueOnce(new Error('ADMIN_REQUIRED'));
      await upload(container, 'not-admin.xlsx');
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'ADMIN_REQUIRED'));
      expect(mockRefusalReason).not.toHaveBeenCalled();
    });

    it('never asks after other errors or a reviewed sheet', async () => {
      mockPreviewPricing.mockRejectedValueOnce(new Error('PRICING_DUPLICATE_PRODUCT_ID'));
      const { container } = render(<Products />);
      await upload(container);
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'PRICING_DUPLICATE_PRODUCT_ID'));

      mockPreviewPricing.mockResolvedValueOnce({ ...(await inlinePreview()), source: 'pricing_worksheet' });
      await upload(container, 'good.xlsx');
      await screen.findByRole('button', { name: 'Apply approved changes' });
      expect(mockRefusalReason).not.toHaveBeenCalled();
    });

    it('drops a late reason that belongs to an earlier upload', async () => {
      let answerFirst: (reason: string) => void = () => undefined;
      mockPreviewPricing.mockRejectedValueOnce({ message: 'WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED' });
      mockRefusalReason.mockReturnValueOnce(new Promise<string>((resolve) => { answerFirst = resolve; }));
      const { container } = render(<Products />);
      await upload(container, 'first.xlsx');
      await waitFor(() => expect(mockRefusalReason).toHaveBeenCalledTimes(1));

      // A second file is chosen while the first file's reason is still on its way.
      mockParsePricing.mockResolvedValueOnce({ exportId: 'export-2', expiresAt: '2999-01-01T00:00:00+00:00', rows: [] });
      mockPreviewPricing.mockRejectedValueOnce(new Error('PRICING_DUPLICATE_PRODUCT_ID'));
      await upload(container, 'second.xlsx');
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'PRICING_DUPLICATE_PRODUCT_ID'));

      answerFirst('ALREADY_APPLIED');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockToast).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a review', true],
      ['an error', false],
    ])('drops %s for an earlier file once a newer file is chosen', async (_label, succeeds) => {
      const preview = { ...(await inlinePreview()), source: 'pricing_worksheet' };
      let settleFirst: () => void = () => undefined;
      mockPreviewPricing.mockReturnValueOnce(new Promise((resolve, reject) => {
        settleFirst = () => (succeeds ? resolve(preview) : reject(new Error('PRICING_DUPLICATE_PRODUCT_ID')));
      }));
      const { container } = render(<Products />);
      await upload(container, 'first.xlsx');
      await waitFor(() => expect(mockPreviewPricing).toHaveBeenCalledTimes(1));

      const tooBig = new File(['abc'], 'huge.xlsx');
      Object.defineProperty(tooBig, 'size', { value: pricingWorkbookFileLimit + 1 });
      fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!, { target: { files: [tooBig] } });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/MB or smaller/)));

      settleFirst();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByRole('button', { name: 'Apply approved changes' })).toBeNull();
      expect(mockToast).toHaveBeenCalledTimes(1);
    });

    it("closes an earlier file's review when a newer file is chosen, even one refused before it is read", async () => {
      mockPreviewPricing.mockResolvedValueOnce({ ...(await inlinePreview()), source: 'pricing_worksheet' });
      const { container } = render(<Products />);
      await upload(container, 'first.xlsx');
      await screen.findByRole('button', { name: 'Apply approved changes' });

      const tooBig = new File(['abc'], 'huge.xlsx');
      Object.defineProperty(tooBig, 'size', { value: pricingWorkbookFileLimit + 1 });
      fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!, { target: { files: [tooBig] } });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/MB or smaller/)));
      expect(screen.queryByRole('button', { name: 'Apply approved changes' })).toBeNull();
    });

    it('never asks for a review of an earlier file still being read when a newer file is chosen', async () => {
      let finishParse: () => void = () => undefined;
      mockParsePricing.mockReturnValueOnce(new Promise((resolve) => {
        finishParse = () => resolve({ exportId: 'export-1', expiresAt: '2999-01-01T00:00:00+00:00', rows: [] });
      }));
      const { container } = render(<Products />);
      await upload(container, 'first.xlsx');
      await waitFor(() => expect(mockParsePricing).toHaveBeenCalledTimes(1));

      const tooBig = new File(['abc'], 'huge.xlsx');
      Object.defineProperty(tooBig, 'size', { value: pricingWorkbookFileLimit + 1 });
      fireEvent.change(container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!, { target: { files: [tooBig] } });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/MB or smaller/)));

      finishParse();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mockPreviewPricing).not.toHaveBeenCalled();
      expect(mockToast).toHaveBeenCalledTimes(1);
    });

    it('shows no late message after the admin leaves the page', async () => {
      let answerFirst: (reason: string) => void = () => undefined;
      mockPreviewPricing.mockRejectedValueOnce({ message: 'WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED' });
      mockRefusalReason.mockReturnValueOnce(new Promise<string>((resolve) => { answerFirst = resolve; }));
      const { container, unmount } = render(<Products />);
      await upload(container, 'first.xlsx');
      await waitFor(() => expect(mockRefusalReason).toHaveBeenCalledTimes(1));

      unmount();
      answerFirst('ALREADY_APPLIED');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockToast).not.toHaveBeenCalled();
    });

    it('drops a late reason after a newer file is refused before it is read, and frees the button', async () => {
      let answerFirst: (reason: string) => void = () => undefined;
      mockPreviewPricing.mockRejectedValueOnce({ message: 'WORKBOOK_EXPORT_CONSUMED_OR_EXPIRED' });
      mockRefusalReason.mockReturnValueOnce(new Promise<string>((resolve) => { answerFirst = resolve; }));
      const { container } = render(<Products />);
      await upload(container, 'first.xlsx');
      await waitFor(() => expect(mockRefusalReason).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('button', { name: 'Review Pricing File' })).toBeDisabled();

      const tooBig = new File(['abc'], 'huge.xlsx');
      Object.defineProperty(tooBig, 'size', { value: pricingWorkbookFileLimit + 1 });
      const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!;
      fireEvent.change(input, { target: { files: [tooBig] } });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/MB or smaller/)));
      expect(screen.getByRole('button', { name: 'Review Pricing File' })).toBeEnabled();

      answerFirst('ALREADY_APPLIED');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockToast).toHaveBeenCalledTimes(1);
      expect(mockParsePricing).toHaveBeenCalledTimes(1);
    });
  });

  it('exports the full price sheet: every active product, never an inactive one', async () => {
    mockExportPricing.mockRejectedValue(new Error('stop after the request'));
    mockProducts.push({ ...product, id: '44444444-4444-4444-8444-444444444444', product_name: 'Retired', is_active: false });
    render(<Products />);
    const full = await screen.findByRole('button', { name: 'Full price sheet' });
    await waitFor(() => expect(full).toBeEnabled());
    fireEvent.click(full);

    await waitFor(() => expect(mockExportPricing).toHaveBeenCalledWith(expect.objectContaining({
      productIds: [product.id],
    })));
  });

  it('gives each exported product list its own export key, and a retry of the same list the same key', async () => {
    // The full price sheet is another list, so it gets its own key the same way; the one-row test
    // ceiling keeps this to two one-product lists.
    mockExportPricing.mockRejectedValue(new Error('stop after the request'));
    const fungicideId = '55555555-5555-4555-8555-555555555555';
    mockProducts.push({ ...product, id: fungicideId, product_name: 'Fungicide Product', category: 'Fungicide' });
    render(<Products />);
    const categoryFilter = await screen.findByLabelText('Filter by category');
    const exportButton = screen.getByRole('button', { name: 'Pricing .xlsx' });
    fireEvent.change(categoryFilter, { target: { value: 'Herbicide' } });
    await waitFor(() => expect(exportButton).toBeEnabled());
    fireEvent.click(exportButton);
    await waitFor(() => expect(mockExportPricing).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(exportButton).toBeEnabled());
    fireEvent.click(exportButton);
    await waitFor(() => expect(mockExportPricing).toHaveBeenCalledTimes(2));
    fireEvent.change(categoryFilter, { target: { value: 'Fungicide' } });
    await waitFor(() => expect(exportButton).toBeEnabled());
    fireEvent.click(exportButton);
    await waitFor(() => expect(mockExportPricing).toHaveBeenCalledTimes(3));

    const [first, retry, other] = mockExportPricing.mock.calls.map(([args]) => args);
    expect(first.productIds).toEqual([product.id]);
    expect(retry.idempotencyKey).toBe(first.idempotencyKey);
    expect(other.productIds).toEqual([fungicideId]);
    expect(other.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('exports only the products the search shows, and names the file by the business day', async () => {
    const exported = { rows: [{ product_id: product.id }] };
    mockExportPricing.mockResolvedValue(exported);
    mockGeneratePricing.mockResolvedValue(new Blob(['xlsx']));
    // jsdom has no object URLs; add them for this test only.
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:pricing'), revokeObjectURL: vi.fn() });
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    // 03:00 UTC on Nov 25 is still Nov 24 in Chicago, so a UTC file name would be a day ahead.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T03:00:00Z'));
    try {
      render(<Products />);
      const exportButton = await screen.findByRole('button', { name: 'Pricing .xlsx' });
      await waitFor(() => expect(exportButton).toBeEnabled());
      // A search that hides every row exports nothing.
      const search = screen.getByPlaceholderText('Search products...');
      fireEvent.change(search, { target: { value: 'no such product' } });
      expect(screen.getByText('Table shows 0 rows')).toBeInTheDocument();
      fireEvent.click(exportButton);
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', 'Select at least one active Product to export.'));
      expect(mockExportPricing).not.toHaveBeenCalled();

      // A search that shows the product exports it.
      fireEvent.change(search, { target: { value: product.product_name } });
      expect(screen.getByText('Table shows 1 rows')).toBeInTheDocument();
      fireEvent.click(exportButton);
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Exported 1 Product pricing row(s).'));
      expect(mockExportPricing).toHaveBeenCalledWith(expect.objectContaining({ productIds: [product.id] }));
      expect(mockMsrpIds).toHaveBeenCalledExactlyOnceWith('id', [product.id]);
      expect(mockGeneratePricing).toHaveBeenCalledWith(exported, [], expect.objectContaining({
        msrpByProduct: new Map([[product.id, 7305]]),
      }));
      expect(clicked).toEqual(['crx-product-pricing-2026-11-24.xlsx']);
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      Reflect.deleteProperty(URL, 'createObjectURL');
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('exports the internal CSV with aligned MSRP after Cost, including zero and a literal dash', async () => {
    mockProducts.push(
      { ...product, id: 'zero', product_name: 'Zero MSRP', msrp_cents: 0 },
      { ...product, id: 'blank', product_name: 'Blank MSRP', msrp_cents: null },
    );
    const createUrl = vi.fn<(blob: Blob) => string>(() => 'blob:internal-csv');
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      render(<Products />);
      const menu = await screen.findByRole('button', { name: 'Download' });
      await waitFor(() => expect(menu).toBeEnabled());
      fireEvent.click(menu);
      fireEvent.click(screen.getAllByRole('button', { name: 'Internal (cost + margin)' })[1]);
      const csv = await readCsv(createUrl.mock.calls[0][0]);
      const [header, ...rows] = parseCsvRecords(csv).map(({ cells }) => cells);
      const msrp = header.indexOf('MSRP');
      expect(msrp).toBe(header.indexOf('Cost') + 1);
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.length === header.length)).toBe(true);
      expect(rows.map((row) => row[msrp])).toEqual(['$1,234.56', '$0.00', '-']);
    } finally {
      click.mockRestore();
      Reflect.deleteProperty(URL, 'createObjectURL');
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('sends MSRP after Cost to the internal PDF and keeps it off the Customer Sales Sheet', async () => {
    mockProducts.push(
      { ...product, id: 'zero', product_name: 'Zero MSRP', msrp_cents: 0 },
      { ...product, id: 'blank', product_name: 'Blank MSRP', msrp_cents: null },
    );
    render(<Products />);
    const menu = await screen.findByRole('button', { name: 'Download' });
    await waitFor(() => expect(menu).toBeEnabled());
    fireEvent.click(menu);
    fireEvent.click(screen.getAllByRole('button', { name: 'Internal (cost + margin)' })[0]);
    await waitFor(() => expect(downloadReportPdf).toHaveBeenCalledOnce());
    const [internal] = vi.mocked(downloadReportPdf).mock.calls[0];
    const msrp = internal.columns.findIndex(({ header }) => header === 'MSRP');
    expect(msrp).toBe(internal.columns.findIndex(({ header }) => header === 'Cost') + 1);
    expect(internal.data.map((row) => internal.columns[msrp].format?.(row.msrp_cents))).toEqual(['$1,234.56', '$0.00', '-']);

    await waitFor(() => expect(menu).toBeEnabled());
    fireEvent.click(menu);
    fireEvent.click(screen.getAllByRole('button', { name: 'Customer Sales Sheet' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Customer Sales Sheet' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Select Test Farm' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(downloadReportPdf).toHaveBeenCalledTimes(2));
    const [customer]: [ReportPdfOptions] = vi.mocked(downloadReportPdf).mock.calls[1];
    expect(customer.columns.map(({ header }) => header)).not.toContain('MSRP');
    expect(customer.data[0]).toMatchObject({ price: product.tier2_price });
    expect(customer.data[0]).not.toHaveProperty('msrp_cents');
  });

  it('gives sales reps no internal CSV or PDF action', async () => {
    mockRole.current = 'sales_rep';
    render(<Products />);
    const menu = await screen.findByRole('button', { name: 'Download' });
    await waitFor(() => expect(menu).toBeEnabled());
    fireEvent.click(menu);
    expect(screen.getAllByRole('button', { name: 'Customer Sales Sheet' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Internal (cost + margin)' })).not.toBeInTheDocument();
  });

  it('rejects an oversized pricing workbook before reading or parsing the file', async () => {
    const { container } = render(<Products />);
    await screen.findByRole('button', { name: 'Review Pricing File' });
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^=".xlsx"]')!;
    const arrayBuffer = vi.fn();
    const file = new File(['small test payload'], 'oversized.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    Object.defineProperty(file, 'size', { value: pricingWorkbookFileLimit + 1 });
    Object.defineProperty(file, 'arrayBuffer', { value: arrayBuffer });

    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'Pricing workbooks must be 10 MB or smaller.',
    ));
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(mockParsePricing).not.toHaveBeenCalled();
    expect(mockPreviewPricing).not.toHaveBeenCalled();
  });

  it('rejects an export that would exceed the workbook import row limit', async () => {
    mockProducts.push({
      ...product,
      id: '33333333-3333-4333-8333-333333333333',
      product_name: 'Second Inline Pricing Product',
      sku: 'INLINE-002',
    });
    render(<Products />);
    const exportButton = await screen.findByRole('button', { name: 'Pricing .xlsx' });
    await waitFor(() => expect(exportButton).toBeEnabled());

    // The production ceiling is 5,000. This test uses a one-row ceiling and two
    // fixtures to prove the guard without manufacturing 5,001 rows.
    fireEvent.click(exportButton);

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'Pricing workbooks are limited to 1 Products. Narrow the filters or select a smaller batch.',
    ));
  });
});
