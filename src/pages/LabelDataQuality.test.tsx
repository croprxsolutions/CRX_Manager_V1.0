import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { EpaLookupResult, LabelCoverageReport } from '../types';

const CACHE_KEY = 'crx-label-data-quality-run-v2';
const EPA_BASELINES = [
  { label: 'SQL NULL', raw: null },
  { label: 'stored empty string', raw: '' },
  { label: 'padded text', raw: ' 100-885 ' },
] as const;

const H = vi.hoisted(() => ({
  products: [
    {
      id: 'product-1',
      product_name: 'Callisto Herbicide',
      epa_registration: '100-885',
      is_rup: false,
      signal_word: null,
    },
  ] as Array<Record<string, unknown>>,
  productsReadError: null as { message: string } | null,
  mutationResults: [] as Array<{ data: unknown; error: unknown }>,
  updateFilters: [] as Array<Array<{ kind: string; column: string; value: unknown }>>,
  updateHold: null as Promise<void> | null,
  invoke: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  is: vi.fn(),
  update: vi.fn(),
  checkMutationResult: vi.fn(),
  logActivity: vi.fn(),
  toast: vi.fn(),
  captureException: vi.fn(),
  getProductParents: vi.fn(),
}));

const coverage: LabelCoverageReport = {
  total_active_products: 595,
  signal_word: 0,
  rei_hours: 0,
  phi_days: 0,
  epa_registration: 299,
  max_label_rate: 0,
  pending_drafts: 0,
  accepted_drafts: 0,
  rejected_drafts: 0,
  needs_manual: 0,
};

function verifiedLookup(overrides: Partial<EpaLookupResult> = {}): EpaLookupResult {
  return {
    found: true,
    regType: 'section3',
    eparegno: '264-849',
    productname: 'Callisto Herbicide',
    signalWordCanonical: 'Caution',
    needsManual: false,
    manufacturer: 'EPA Manufacturer',
    rupYn: 'No',
    productStatus: 'Active',
    isCancelled: false,
    activeIngredients: [],
    latestLabelPdfUrl: null,
    labelPdfs: [],
    ...overrides,
  };
}

function cacheCorrectionResult(
  rawEpa: string | null,
  displayEpa: string,
  signalWord: string | null = null,
  findingType: 'NAME_MISMATCH' | 'UNSUPPORTED_REGNUM' = 'NAME_MISMATCH',
): void {
  const found = findingType === 'NAME_MISMATCH';
  sessionStorage.setItem(CACHE_KEY, JSON.stringify({
    version: 1,
    checkedAt: '2026-07-10T20:00:00.000Z',
    rows: [{
      id: 'product-1',
      productName: 'Callisto Herbicide',
      registrationNumber: displayEpa,
      epaProductName: found ? 'Different EPA Name' : '',
      product: {
        id: 'product-1',
        product_name: 'Callisto Herbicide',
        epa_registration: displayEpa,
        epaRegistrationDb: rawEpa,
        is_rup: false,
        signal_word: signalWord,
      },
      epa: found ? {
        found: true,
        productName: 'Different EPA Name',
        status: 'Active',
        isCancelled: false,
      } : null,
      findings: [{
        type: findingType,
        level: found ? 'suspected_error' : 'action',
        registrationNumber: displayEpa,
        productId: 'product-1',
        productName: 'Callisto Herbicide',
        message: findingType,
      }],
    }],
  }));
}

function setProductBaseline(rawEpa: string | null, signalWord: string | null = null): void {
  const displayEpa = rawEpa?.trim() ?? '';
  H.products = [{
    id: 'product-1',
    product_name: 'Callisto Herbicide',
    epa_registration: rawEpa,
    is_active: true,
    category: 'Herbicide',
    is_rup: false,
    signal_word: signalWord,
  }];
  sessionStorage.clear();
  if (displayEpa) {
    cacheCorrectionResult(
      rawEpa,
      displayEpa,
      signalWord,
      displayEpa.includes(' ') ? 'UNSUPPORTED_REGNUM' : 'NAME_MISMATCH',
    );
  }
}

vi.mock('../lib/db', () => {
  function productBuilder() {
    let updateValues: Record<string, unknown> | null = null;
    let missingEpaQuery = false;
    const readError = H.productsReadError;
    const filters: Array<{ kind: 'eq' | 'is' | 'not' | 'in'; column: string; value: unknown }> = [];
    const builder: Record<string, unknown> = {};
    const self = () => builder;
    const matches = (product: Record<string, unknown>) => filters.every((filter) => {
      const value = product[filter.column];
      if (filter.kind === 'eq') {
        // Existing fixtures omitted is_active; treat those as active rows.
        return value === filter.value
          || (filter.column === 'is_active' && value === undefined && filter.value === true);
      }
      if (filter.kind === 'is') return value === filter.value;
      if (filter.kind === 'not') return value !== filter.value;
      return Array.isArray(filter.value) && filter.value.includes(value);
    });

    builder.select = vi.fn((columns?: unknown) => {
      H.select(columns);
      return builder;
    });
    builder.eq = vi.fn((column: string, value: unknown) => {
      H.eq(column, value);
      filters.push({ kind: 'eq', column, value });
      return builder;
    });
    builder.is = vi.fn((column: string, value: unknown) => {
      H.is(column, value);
      filters.push({ kind: 'is', column, value });
      return builder;
    });
    builder.not = vi.fn((column: string, _operator: string, value: unknown) => {
      filters.push({ kind: 'not', column, value });
      return builder;
    });
    builder.in = vi.fn((column: string, value: unknown) => {
      filters.push({ kind: 'in', column, value });
      return builder;
    });
    builder.or = vi.fn((expression: string) => {
      missingEpaQuery = expression === 'epa_registration.is.null,epa_registration.eq.';
      return builder;
    });
    builder.order = vi.fn(self);
    builder.range = vi.fn(self);
    builder.update = vi.fn((values: unknown) => {
      H.update(values);
      updateValues = values as Record<string, unknown>;
      return builder;
    });
    builder.then = vi.fn((resolve: (value: unknown) => void, reject: (reason: unknown) => void) => (
      Promise.resolve(updateValues ? H.updateHold : null).then(() => {
        if (updateValues) {
          H.updateFilters.push([...filters]);
          const matched = H.products.filter(matches);
          const override = H.mutationResults.shift();
          if (override) {
            if (!override.error && Array.isArray(override.data)) {
              const returnedIds = new Set(override.data.flatMap((row) => (
                row && typeof row === 'object' && 'id' in row && typeof row.id === 'string' ? [row.id] : []
              )));
              H.products = H.products.map((product) => (
                matches(product) && typeof product.id === 'string' && returnedIds.has(product.id)
                  ? { ...product, ...updateValues }
                  : product
              ));
            }
            return override;
          }
          H.products = H.products.map((product) => (
            matches(product) ? { ...product, ...updateValues } : product
          ));
          return { data: matched.map((product) => ({ id: product.id })), error: null };
        }
        if (readError) return { data: null, error: readError };
        return {
          data: H.products.filter((product) => matches(product)
            && (!missingEpaQuery || product.epa_registration === null || product.epa_registration === '')),
          error: null,
        };
      }).then(resolve, reject)
    ));
    return builder;
  }

  H.from.mockImplementation(() => productBuilder());

  return {
    supabase: {
      from: H.from,
      functions: { invoke: H.invoke },
    },
    supabaseUntyped: { rpc: H.rpc },
    assertRpcResult: (data: unknown) => {
      if (data == null) throw new Error('RPC returned no data');
      return data;
    },
    checkMutationResult: H.checkMutationResult,
  };
});

// The real throttle is page-wide state: lookups from earlier tests would delay later Verify clicks past waitFor.
vi.mock('../lib/epaRequestThrottle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/epaRequestThrottle')>()),
  waitForEpaRequestSlot: async () => true,
}));
vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: H.toast }),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'profile-1' } }),
}));

vi.mock('../lib/activityLogger', () => ({
  logActivity: H.logActivity,
}));

vi.mock('../lib/productParents', () => ({
  getProductParents: H.getProductParents,
}));

vi.mock('../lib/sentry', () => ({
  Sentry: { captureException: H.captureException },
}));

import LabelDataQuality from './LabelDataQuality';

async function verifyCorrection(productName: string, registrationNumber: string): Promise<void> {
  fireEvent.change(await screen.findByLabelText(`Corrected EPA registration for ${productName}`), {
    target: { value: registrationNumber },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
}

describe('LabelDataQuality', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.products = [{
      id: 'product-1',
      product_name: 'Callisto Herbicide',
      epa_registration: '100-885',
      is_rup: false,
      signal_word: null,
    }];
    H.productsReadError = null;
    H.mutationResults = [];
    H.updateFilters = [];
    H.updateHold = null;
    H.rpc.mockResolvedValue({ data: coverage, error: null });
    H.getProductParents.mockResolvedValue([]);
    H.invoke.mockResolvedValue({ data: verifiedLookup(), error: null });
    sessionStorage.clear();
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({
      version: 1,
      checkedAt: '2026-07-10T20:00:00.000Z',
      rows: [{
        id: 'product-1',
        productName: 'Callisto Herbicide',
        registrationNumber: '100-885',
        epaProductName: 'Dividend XL',
        product: {
          id: 'product-1',
          product_name: 'Callisto Herbicide',
          epa_registration: '100-885',
          epaRegistrationDb: '100-885',
          is_rup: false,
          signal_word: null,
        },
        epa: {
          found: true,
          productName: 'Dividend XL',
          status: 'Active',
          isCancelled: false,
        },
        findings: [{
          type: 'NAME_MISMATCH',
          level: 'suspected_error',
          registrationNumber: '100-885',
          productId: 'product-1',
          productName: 'Callisto Herbicide',
          message: 'The EPA product name is clearly different.',
          ourValue: 'Callisto Herbicide',
          epaValue: 'Dividend XL',
        }],
      }],
    }));
  });

  it('renders cached findings and saves only after the corrected number is EPA-verified', async () => {
    const cachedRun = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}');
    cachedRun.rows[0].product.signal_word = 'Danger';
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(cachedRun));

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Dividend XL')).toBeInTheDocument();
    expect(screen.getAllByText('Name mismatch')).toHaveLength(2);
    expect(await screen.findByText('299')).toBeInTheDocument();

    const input = screen.getByLabelText('Corrected EPA registration for Callisto Herbicide');
    const saveButton = screen.getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(input, { target: { value: ' 264-849 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(H.invoke).toHaveBeenCalledWith('epa-lookup', {
      body: { regNumber: '264-849' },
    }));
    const verifiedLabel = await screen.findByText(/Verified EPA product:/);
    expect(verifiedLabel.parentElement).toHaveTextContent('Callisto Herbicide');
    expect(saveButton).toBeEnabled();

    fireEvent.change(input, { target: { value: '264-850' } });
    expect(saveButton).toBeDisabled();
    fireEvent.change(input, { target: { value: '264-849' } });
    expect(saveButton).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledTimes(2));
    expect(saveButton).toBeEnabled();

    fireEvent.click(saveButton);

    await waitFor(() => expect(H.update).toHaveBeenCalledWith({
      epa_registration: '264-849',
      signal_word: null,
    }));
    expect(H.eq).toHaveBeenCalledWith('id', 'product-1');
    expect(H.checkMutationResult).toHaveBeenCalledWith(
      expect.objectContaining({ error: null }),
      'update_product_epa_registration',
    );
    expect(H.logActivity).toHaveBeenCalledWith({
      event: 'product_epa_registration_corrected',
      description: 'Corrected EPA registration for Callisto Herbicide (product-1) from 100-885 to 264-849; verified EPA product: Callisto Herbicide.',
      performedBy: 'profile-1',
      entityType: 'product',
      entityId: 'product-1',
    });
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith(
      'success',
      expect.stringContaining('verified EPA registration 264-849'),
    ));
    expect(await screen.findByRole('button', { name: 'Apply “Caution”' })).toBeDisabled();
    const savedCache = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}');
    expect(savedCache.rows[0].product.signal_word).toBeNull();
  });

  it.each(EPA_BASELINES)('rejects a stale save from the $label EPA baseline', async ({ raw }) => {
    setProductBaseline(raw);
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '264-849');

    H.products = H.products.map((product) => ({ ...product, epa_registration: '200-222' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const staleMessage = raw?.trim()
      ? 'This product changed or is no longer editable since the last EPA check. Run the check again before saving.'
      : 'This product changed or is no longer editable since the list loaded. Verify its EPA number again from the reloaded list before saving.';
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('info', staleMessage));
    expect(H.update).toHaveBeenCalledWith({ epa_registration: '264-849', signal_word: null });
    expect(H.eq).toHaveBeenCalledWith('id', 'product-1');
    expect(H.updateFilters.at(-1)).toContainEqual({ kind: 'eq', column: 'is_active', value: true });
    if (raw === null) expect(H.is).toHaveBeenCalledWith('epa_registration', null);
    else expect(H.eq).toHaveBeenCalledWith('epa_registration', raw);
    expect(H.select).toHaveBeenCalledWith('id');
    expect(H.checkMutationResult).not.toHaveBeenCalled();
    expect(H.logActivity).not.toHaveBeenCalled();
    expect(H.toast).not.toHaveBeenCalledWith('success', expect.any(String));
    await waitFor(() => expect(screen.queryByLabelText('Corrected EPA registration for Callisto Herbicide'))
      .not.toBeInTheDocument());
    expect(sessionStorage.getItem(CACHE_KEY) ?? '').not.toContain('product-1');
  });

  it.each(EPA_BASELINES)('saves an uncontested correction from the $label EPA baseline', async ({ raw }) => {
    setProductBaseline(raw);
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '264-849');
    await screen.findByText('595');
    const coverageCallsBeforeSave = H.rpc.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.checkMutationResult).toHaveBeenCalledWith(
      expect.objectContaining({ error: null }),
      'update_product_epa_registration',
    ));
    expect(H.update).toHaveBeenCalledWith({ epa_registration: '264-849', signal_word: null });
    expect(H.eq).toHaveBeenCalledWith('id', 'product-1');
    expect(H.updateFilters.at(-1)).toContainEqual({ kind: 'eq', column: 'is_active', value: true });
    if (raw === null) expect(H.is).toHaveBeenCalledWith('epa_registration', null);
    else expect(H.eq).toHaveBeenCalledWith('epa_registration', raw);
    expect(H.select).toHaveBeenCalledWith('id');
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: raw === null || raw === '' ? 'product_epa_registration_set' : 'product_epa_registration_corrected',
    }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith(
      'success',
      expect.stringContaining('verified EPA registration 264-849'),
    ));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(coverageCallsBeforeSave + 1));
    expect(H.products[0]).toMatchObject({ epa_registration: '264-849', signal_word: null });
  });

  it('rejects a save when the product is deactivated after verification', async () => {
    setProductBaseline('100-885');
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '264-849');
    H.products = H.products.map((product) => ({ ...product, is_active: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.toast).toHaveBeenCalledWith(
      'info',
      'This product changed or is no longer editable since the last EPA check. Run the check again before saving.',
    ));
    expect(H.updateFilters.at(-1)).toContainEqual({ kind: 'eq', column: 'is_active', value: true });
    expect(H.products[0]).toMatchObject({ epa_registration: '100-885', is_active: false });
    expect(H.logActivity).not.toHaveBeenCalled();
  });

  it('does not write an identical EPA key', async () => {
    setProductBaseline('100-885', 'Warning');
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ eparegno: '100-885' }),
      error: null,
    });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '100-885');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('info', 'That EPA number matches the one loaded for this product. Nothing to save.'));
    expect(H.update).not.toHaveBeenCalled();
    expect(H.checkMutationResult).not.toHaveBeenCalled();
    expect(H.logActivity).not.toHaveBeenCalled();
    expect(H.products[0]).toMatchObject({ epa_registration: '100-885', signal_word: 'Warning' });
  });

  it('cleans up a padded stored EPA that has the same number', async () => {
    setProductBaseline(' 100-885 ', 'Warning');
    H.invoke.mockResolvedValue({ data: verifiedLookup({ eparegno: '100-885' }), error: null });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '100-885');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.checkMutationResult).toHaveBeenCalled());
    expect(H.update).toHaveBeenCalledWith({ epa_registration: '100-885' });
    expect(H.updateFilters.at(-1)).toContainEqual({ kind: 'eq', column: 'epa_registration', value: ' 100-885 ' });
    expect(H.products[0]).toMatchObject({ epa_registration: '100-885', signal_word: 'Warning' });
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({ event: 'product_epa_registration_spelling_cleanup' }));
  });

  it('treats a stored non-breaking space as a real change that clears the signal word', async () => {
    setProductBaseline('100-885 ', 'Warning');
    H.invoke.mockResolvedValue({ data: verifiedLookup({ eparegno: '100-885' }), error: null });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '100-885');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.stringContaining('verified EPA registration 100-885')));
    expect(H.update).toHaveBeenCalledWith({ epa_registration: '100-885', signal_word: null });
  });

  it('treats a spelling cleanup that matches no row as stale and writes nothing', async () => {
    setProductBaseline('100 -885', 'Danger');
    H.invoke.mockResolvedValue({ data: verifiedLookup({ eparegno: '100-885' }), error: null });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '100-885');
    H.products = H.products.map((product) => ({ ...product, epa_registration: '200-222' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.toast).toHaveBeenCalledWith(
      'info',
      'This product changed or is no longer editable since the last EPA check. Run the check again before saving.',
    ));
    expect(H.update).toHaveBeenCalledWith({ epa_registration: '100-885' });
    expect(H.products[0]).toMatchObject({ epa_registration: '200-222', signal_word: 'Danger' });
    expect(H.checkMutationResult).not.toHaveBeenCalled();
    expect(H.logActivity).not.toHaveBeenCalled();
  });

  it('refuses to start an EPA check while a save is in flight', async () => {
    setProductBaseline('100-885');
    let release: () => void = () => {};
    H.updateHold = new Promise<void>((resolve) => { release = resolve; });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '264-849');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(H.update).toHaveBeenCalledTimes(1));
    const lookupsBefore = H.invoke.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Run EPA check/ }));

    expect(H.toast).toHaveBeenCalledWith('info', 'Wait for the EPA number save to finish before running the check.');
    expect(H.invoke).toHaveBeenCalledTimes(lookupsBefore);
    release();
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.stringContaining('verified EPA registration 264-849')));
  });

  it('cleans up a rejected stored spelling without clearing its signal word', async () => {
    setProductBaseline('100 -885', 'Danger');
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ eparegno: '100-885' }),
      error: null,
    });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '100-885');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.checkMutationResult).toHaveBeenCalled());
    expect(H.update).toHaveBeenCalledWith({ epa_registration: '100-885' });
    expect(H.eq).toHaveBeenCalledWith('epa_registration', '100 -885');
    expect(H.updateFilters.at(-1)).toContainEqual({ kind: 'eq', column: 'is_active', value: true });
    expect(H.select).toHaveBeenCalledWith('id');
    expect(H.products[0]).toMatchObject({ epa_registration: '100-885', signal_word: 'Danger' });
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_epa_registration_spelling_cleanup',
      description: expect.stringContaining('Cleaned up EPA registration spelling'),
    }));
    expect(H.logActivity).not.toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_epa_registration_corrected',
    }));
    expect(H.toast).toHaveBeenCalledWith(
      'success',
      'Cleaned up EPA registration spelling for Callisto Herbicide to 100-885.',
    );
  });

  it('reports both reload failures after a zero-row save', async () => {
    setProductBaseline('100-885');
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '264-849');
    H.products = H.products.map((product) => ({ ...product, epa_registration: '200-222' }));
    await screen.findByText('595');
    H.productsReadError = { message: 'products offline' };
    H.rpc.mockResolvedValueOnce({ data: null, error: { message: 'coverage offline' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(H.toast).toHaveBeenCalledWith('error', 'Products failed to load: products offline');
      expect(H.toast).toHaveBeenCalledWith('error', 'Coverage report failed: coverage offline');
    });
    expect(H.toast).toHaveBeenCalledWith(
      'info',
      'This product changed or is no longer editable since the last EPA check. Run the check again before saving.',
    );
    expect(H.logActivity).not.toHaveBeenCalled();
    expect(H.checkMutationResult).not.toHaveBeenCalled();
  });

  it('keeps the confirmed save message when the coverage refresh fails', async () => {
    setProductBaseline('100-885');
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await verifyCorrection('Callisto Herbicide', '264-849');
    await screen.findByText('595');
    H.rpc.mockResolvedValueOnce({ data: null, error: { message: 'coverage offline' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(H.toast).toHaveBeenCalledWith(
        'success',
        expect.stringContaining('verified EPA registration 264-849'),
      );
      expect(H.toast).toHaveBeenCalledWith('error', 'Coverage report failed: coverage offline');
    });
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_epa_registration_corrected',
    }));
  });

  it('renders pesticide products missing an EPA number and saves a first verified number', async () => {
    sessionStorage.clear();
    H.products = [{
      id: 'missing-1',
      product_name: 'Missing Herbicide',
      epa_registration: null,
      is_active: true,
      is_rup: false,
      signal_word: null,
      category: 'Herbicide',
    }];
    H.invoke.mockResolvedValue({ data: verifiedLookup({ productname: 'Missing Herbicide' }), error: null });

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Missing Herbicide')).toBeInTheDocument();
    expect(screen.getAllByText('Missing EPA number')).toHaveLength(2);
    expect(screen.getByText('No EPA number saved')).toBeInTheDocument();

    const input = screen.getByLabelText('Corrected EPA registration for Missing Herbicide');
    fireEvent.change(input, { target: { value: '264-849' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Verify' })[0]);
    await waitFor(() => expect(H.invoke).toHaveBeenCalledWith('epa-lookup', {
      body: { regNumber: '264-849' },
    }));

    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    await waitFor(() => expect(H.update).toHaveBeenCalledWith({
      epa_registration: '264-849',
      signal_word: null,
    }));
    expect(H.eq).toHaveBeenCalledWith('id', 'missing-1');
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_epa_registration_set',
      description: expect.stringContaining('Set EPA registration for Missing Herbicide'),
    }));
  });

  it('blocks cached signal-word applies until a fresh EPA scan completes', async () => {
    H.products = [{
      id: 'trusted-1',
      product_name: 'Trusted Product',
      epa_registration: '264-849',
      is_rup: false,
      signal_word: null,
    }];
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ productname: 'Trusted Product', signalWordCanonical: 'Warning' }),
      error: null,
    });
    sessionStorage.clear();
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({
      version: 1,
      checkedAt: '2026-07-10T20:00:00.000Z',
      rows: [
        cachedSignalRow('trusted-1', 'Trusted Product', [{ type: 'SIGNAL_WORD_AVAILABLE', epaValue: 'Warning' }]),
      ],
    }));

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    const batchButton = await screen.findByRole('button', { name: 'Apply all 1 EPA signal word' });
    const rowButton = screen.getByRole('button', { name: 'Apply “Warning”' });
    expect(batchButton).toBeDisabled();
    expect(rowButton).toBeDisabled();
    expect(screen.getByText('Re-run the EPA check to apply signal words.')).toBeInTheDocument();
    fireEvent.click(batchButton);
    fireEvent.click(rowButton);
    expect(H.update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Run EPA check/ }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledWith('epa-lookup', {
      body: { regNumber: '264-849' },
    }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Apply all 1 EPA signal word' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Apply “Warning”' })).toBeEnabled();
    });
  });

  it('skips an individual signal-word apply when the product changed after the EPA check', async () => {
    H.products = [{
      id: 'trusted-1',
      product_name: 'Trusted Product',
      epa_registration: '264-849',
      is_rup: false,
      signal_word: null,
    }];
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ productname: 'Trusted Product', signalWordCanonical: 'Warning' }),
      error: null,
    });
    sessionStorage.clear();
    H.mutationResults = [{ data: [], error: null }];

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Run EPA check' }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply “Warning”' }));

    await waitFor(() => expect(H.update).toHaveBeenCalledTimes(1));
    expect(H.eq).toHaveBeenCalledWith('epa_registration', '264-849');
    expect(H.is).toHaveBeenCalledWith('signal_word', null);
    expect(H.logActivity).not.toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_signal_word_applied',
    }));
    expect(H.toast).toHaveBeenCalledWith('info', expect.stringContaining('changed since the last EPA check'));
    expect(screen.getByRole('button', { name: 'Apply “Warning”' })).toBeInTheDocument();
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}');
    expect(cached.rows[0].product.signal_word).toBeNull();
    expect(cached.rows[0].findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'SIGNAL_WORD_AVAILABLE' }),
    ]));
  });

  it('applies an individual signal word when the unchanged database registration has whitespace', async () => {
    H.products = [{
      id: 'whitespace-1',
      product_name: 'Whitespace Product',
      epa_registration: ' 264-849 ',
      is_rup: false,
      signal_word: null,
    }];
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ productname: 'Whitespace Product', signalWordCanonical: 'Warning' }),
      error: null,
    });
    sessionStorage.clear();
    H.mutationResults = [{ data: [{ id: 'whitespace-1' }], error: null }];

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Run EPA check' }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply “Warning”' }));

    await waitFor(() => expect(H.update).toHaveBeenCalledTimes(1));
    expect(H.eq).toHaveBeenCalledWith('epa_registration', ' 264-849 ');
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_signal_word_applied',
      entityId: 'whitespace-1',
    }));
    expect(H.toast).toHaveBeenCalledWith('success', expect.stringContaining('Whitespace Product'));
  });

  it('reports applied, skipped, and failed signal-word batch writes separately', async () => {
    H.products = [
      { id: 'applied-1', product_name: 'Signal Word Product', epa_registration: '264-849', is_rup: false, signal_word: null },
      { id: 'skipped-1', product_name: 'Signal Word Product', epa_registration: '264-850', is_rup: false, signal_word: null },
      { id: 'failed-1', product_name: 'Signal Word Product', epa_registration: '264-851', is_rup: false, signal_word: null },
    ];
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ productname: 'Signal Word Product', signalWordCanonical: 'Warning' }),
      error: null,
    });
    sessionStorage.clear();
    H.mutationResults = [
      { data: [{ id: 'applied-1' }], error: null },
      { data: [], error: null },
      { data: null, error: { message: 'database write rejected' } },
    ];

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Run EPA check' }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledTimes(3), { timeout: 5_000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply all 3 EPA signal words' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply to 3 products' }));

    await waitFor(() => expect(H.update).toHaveBeenCalledTimes(3));
    expect(H.logActivity).toHaveBeenCalledTimes(1);
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_signal_word_applied',
      entityId: 'applied-1',
    }));
    expect(await screen.findByText('Signal-word batch details')).toBeInTheDocument();
    expect(H.toast).toHaveBeenCalledWith(
      'warning',
      'Applied signal word to 1 product · 1 skipped (changed since the last check — re-run) · 1 failed — see details.',
    );
  });

  it('reports an all-skipped signal-word batch as informational', async () => {
    H.products = [
      { id: 'skipped-1', product_name: 'Signal Word Product', epa_registration: '264-849', is_rup: false, signal_word: null },
      { id: 'skipped-2', product_name: 'Signal Word Product', epa_registration: '264-850', is_rup: false, signal_word: null },
    ];
    H.invoke.mockResolvedValue({
      data: verifiedLookup({ productname: 'Signal Word Product', signalWordCanonical: 'Warning' }),
      error: null,
    });
    sessionStorage.clear();
    H.mutationResults = [
      { data: [], error: null },
      { data: [], error: null },
    ];

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Run EPA check' }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply all 2 EPA signal words' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply to 2 products' }));

    await waitFor(() => expect(H.update).toHaveBeenCalledTimes(2));
    expect(H.toast).toHaveBeenCalledWith(
      'info',
      'Applied signal word to 0 products · 2 skipped (changed since the last check — re-run).',
    );
  });

  it('shows a moved registration and a base-matched distributor number after a fresh check', async () => {
    sessionStorage.clear();
    H.products = [
      { id: 'moved-1', product_name: 'Roundup Ultra', epa_registration: '524-475', is_rup: false, signal_word: null },
      { id: 'dist-1', product_name: 'Volley', epa_registration: '62719-671-55467', is_rup: false, signal_word: null },
    ];
    H.invoke.mockImplementation((_name: string, { body }: { body: { regNumber: string } }) => Promise.resolve({
      data: body.regNumber === '62719-671-55467'
        ? verifiedLookup({ regType: 'distributor', eparegno: '62719-671-55467', productname: 'KEYSTONE NXT', signalWordCanonical: 'Warning', transferredTo: null })
        : verifiedLookup({ found: false, eparegno: '105211-77', productname: 'ROUNDUP ULTRA HERBICIDE', transferredTo: '105211-77' }),
      error: null,
    }));

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Run EPA check/ }));
    expect(await screen.findByText('EPA moved this to 105211-77')).toBeInTheDocument();
    expect(await screen.findByText('KEYSTONE NXT')).toBeInTheDocument();
    expect(screen.getAllByText('Moved by EPA').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Distributor name differs').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('No EPA match')).not.toBeInTheDocument();
    // Only the filter dropdown option, no row badge.
    expect(screen.getAllByText('Lookup error')).toHaveLength(1);
    // A moved number never offers the signal-word fill.
    expect(screen.queryByRole('button', { name: 'Apply “Caution”' })).toBeNull();
    // The distributor's base-record signal word stays offered, as for any distributor match.
    expect(screen.getByRole('button', { name: 'Apply “Warning”' })).toBeEnabled();

    fireEvent.change(
      screen.getByLabelText('Corrected EPA registration for Roundup Ultra'),
      { target: { value: '524-475' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('EPA moved 524-475 to 105211-77. Enter the new number to save it.'))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('discards a cached run with internally inconsistent EPA-derived findings', async () => {
    H.products = [];
    sessionStorage.clear();
    const inconsistentRow = cachedSignalRow(
      'inconsistent-1',
      'Inconsistent Product',
      [{ type: 'SIGNAL_WORD_AVAILABLE', epaValue: 'Warning' }],
      false,
    );
    inconsistentRow.findings[0].registrationNumber = 'changed-registration';
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({
      version: 1,
      checkedAt: '2026-07-10T20:00:00.000Z',
      rows: [inconsistentRow],
    }));

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    expect(await screen.findByText('No EPA check results yet')).toBeInTheDocument();
    expect(screen.queryByText('Inconsistent Product')).not.toBeInTheDocument();
  });

  it('discards a legacy cached row without the raw EPA snapshot', async () => {
    const legacyCache = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}') as {
      rows: Array<{ product: { epaRegistrationDb?: string } }>;
    };
    delete legacyCache.rows[0].product.epaRegistrationDb;
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(legacyCache));

    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );

    expect(await screen.findByText('No EPA check results yet')).toBeInTheDocument();
    expect(screen.queryByText('Dividend XL')).not.toBeInTheDocument();
    expect(sessionStorage.getItem(CACHE_KEY)).toBeNull();
    expect(H.invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Run EPA check' }));
    await waitFor(() => expect(H.invoke).toHaveBeenCalledWith('epa-lookup', {
      body: { regNumber: '100-885' },
    }));
  });

  it('replaces the EPA correction with a parent note for a grouped size', async () => {
    H.getProductParents.mockResolvedValue([{ id: 'parent-1', name: 'Callisto 4L', sizes: [{ product_id: 'product-1' }] }]);
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Set on parent Callisto 4L. Correcting a grouped product's EPA number isn't available yet.")).toBeInTheDocument();
    expect(screen.queryByText(/Correct identity/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Corrected EPA registration for Callisto Herbicide')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(H.getProductParents).toHaveBeenCalledWith(null);
  });

  it('keeps the editor when parents fail to load, reports it, and shows the database refusal in plain words', async () => {
    H.getProductParents.mockRejectedValue(new Error('parents offline'));
    H.mutationResults = [{ data: null, error: { message: 'PRODUCT_PARENT_VALUE: epa_registration belongs to parent "Callisto 4L"; edit it on the parent' } }];
    H.checkMutationResult.mockImplementation((result: { error: unknown }) => { if (result.error) throw result.error; });
    render(
      <MemoryRouter initialEntries={['/label-data-quality']}>
        <LabelDataQuality />
      </MemoryRouter>,
    );
    await waitFor(() => expect(H.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'parents offline' }),
      expect.objectContaining({ tags: expect.objectContaining({ action: 'load_product_parents' }) }),
    ));
    const input = await screen.findByLabelText('Corrected EPA registration for Callisto Herbicide');
    fireEvent.change(input, { target: { value: '264-849' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Save failed: Nothing was saved\. Epa_registration belongs to parent "Callisto 4L"/)).toBeInTheDocument();
  });
});

function cachedSignalRow(
  id: string,
  productName: string,
  findings: Array<{ type: string; epaValue?: string }>,
  found = true,
  epaRegistrationDb: string | null = '264-849',
  includeRawSnapshot = true,
) {
  return {
    id,
    productName,
    registrationNumber: '264-849',
    epaProductName: found ? productName : '',
    product: {
      id,
      product_name: productName,
      epa_registration: '264-849',
      ...(includeRawSnapshot ? { epaRegistrationDb } : {}),
      is_rup: false,
      signal_word: null,
    },
    epa: found ? {
      found: true,
      productName,
      status: 'Active',
      isCancelled: false,
    } : {
      found: false,
      productName: null,
      status: null,
      isCancelled: false,
    },
    findings: findings.map((finding) => ({
      type: finding.type,
      level: finding.type === 'SIGNAL_WORD_AVAILABLE' ? 'informational' : 'action',
      registrationNumber: '264-849',
      productId: id,
      productName,
      message: finding.type,
      epaValue: finding.epaValue,
    })),
  };
}
