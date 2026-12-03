import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { EpaLookupResult, LabelCoverageReport } from '../types';

const CACHE_KEY = 'crx-label-data-quality-run-v2';

const H = vi.hoisted(() => ({
  products: [
    {
      id: 'product-1',
      product_name: 'Callisto Herbicide',
      epa_registration: '100-885',
      is_rup: false,
      signal_word: null,
    },
  ],
  missingProducts: [] as Array<Record<string, unknown>>,
  mutationResults: [] as Array<{ data: unknown; error: unknown }>,
  invoke: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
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

vi.mock('../lib/db', async (importOriginal) => {
  H.checkMutationResult.mockImplementation((await importOriginal<typeof import('../lib/db')>()).checkMutationResult);
  function productBuilder() {
    let mutation = false;
    let missingPesticideQuery = false;
    const mutationResult = {
      data: [{ id: 'product-1', epa_registration: '264-849' }],
      error: null,
    };
    const selectResult = { data: H.products, error: null };
    const builder: Record<string, unknown> = {};
    const self = () => builder;

    builder.select = vi.fn(self);
    builder.eq = vi.fn((...args: unknown[]) => {
      H.eq(...args);
      return builder;
    });
    builder.is = vi.fn((...args: unknown[]) => {
      H.is(...args);
      return builder;
    });
    builder.not = vi.fn(self);
    builder.maybeSingle = vi.fn(async () => ({ data: H.products[0] ?? null, error: null }));
    builder.in = vi.fn(() => {
      missingPesticideQuery = true;
      return builder;
    });
    builder.or = vi.fn(self);
    builder.order = vi.fn(self);
    builder.range = vi.fn(self);
    builder.update = vi.fn((values: unknown) => {
      mutation = true;
      H.update(values);
      return builder;
    });
    builder.then = vi.fn((resolve: (value: unknown) => void, reject: (reason: unknown) => void) => (
      Promise.resolve(mutation
        ? H.mutationResults.shift() ?? mutationResult
        : missingPesticideQuery
          ? { data: H.missingProducts, error: null }
          : selectResult).then(resolve, reject)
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
    H.missingProducts = [];
    H.mutationResults = [];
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
    expect(H.eq).toHaveBeenCalledWith('epa_registration', '100-885');
    expect(H.checkMutationResult).toHaveBeenCalledWith(
      expect.objectContaining({ error: null }),
      'EPA registration update',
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
    expect(H.rpc.mock.calls.filter(([name]) => name === 'get_label_coverage_report')).toHaveLength(2);
    const savedCache = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}');
    expect(savedCache.rows[0].product.signal_word).toBeNull();
  });

  it.each([null, ''])('saves a first verified number when the stored EPA number is %j', async (storedRegistration) => {
    sessionStorage.clear();
    H.missingProducts = [{
      id: 'missing-1',
      product_name: 'Missing Herbicide',
      epa_registration: storedRegistration,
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
    if (storedRegistration === null) {
      expect(H.is).toHaveBeenCalledWith('epa_registration', null);
    } else {
      expect(H.eq).toHaveBeenCalledWith('epa_registration', '');
    }
    expect(H.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      event: 'product_epa_registration_set',
      description: expect.stringContaining('Set EPA registration for Missing Herbicide'),
    }));
  });

  it('reloads after a stale correction and clears its old verification and cached finding', async () => {
    const cachedRun = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}');
    cachedRun.rows[0].product.epaRegistrationDb = ' 100-885 ';
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(cachedRun));
    H.mutationResults = [{ data: [], error: null }];

    render(<MemoryRouter><LabelDataQuality /></MemoryRouter>);
    const input = await screen.findByLabelText('Corrected EPA registration for Callisto Herbicide');
    fireEvent.change(input, { target: { value: '264-849' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());

    H.products = [{ ...H.products[0], epa_registration: '264-850' }];
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.stringContaining('This product changed')));
    expect(H.eq).toHaveBeenCalledWith('epa_registration', ' 100-885 ');
    expect(H.toast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(H.logActivity).not.toHaveBeenCalled();
    expect(screen.queryByText('Dividend XL')).not.toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? '{}').rows).toEqual([]);
    expect(H.rpc.mock.calls.filter(([name]) => name === 'get_label_coverage_report')).toHaveLength(2);

    const runAgain = screen.getByRole('button', { name: 'Run EPA check again' });
    await waitFor(() => expect(runAgain).toBeEnabled());
    fireEvent.click(runAgain);
    await waitFor(() => expect(H.invoke).toHaveBeenCalledWith('epa-lookup', { body: { regNumber: '264-850' } }));
  });

  it('shows one stale-save error if the automatic refresh fails', async () => {
    H.mutationResults = [{ data: [], error: null }];
    render(<MemoryRouter><LabelDataQuality /></MemoryRouter>);
    const input = await screen.findByLabelText('Corrected EPA registration for Callisto Herbicide');
    fireEvent.change(input, { target: { value: '264-849' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByText(/Saving this replacement will clear the product/)).toBeInTheDocument();

    H.products = [{ ...H.products[0], epa_registration: '264-850' }];
    H.rpc.mockRejectedValueOnce(new Error('Coverage refresh failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(H.captureException).toHaveBeenCalledWith(expect.any(Error), {
      tags: { page: 'label_data_quality', action: 'load_coverage' },
    }));
    expect(H.toast).toHaveBeenCalledExactlyOnceWith('error', expect.stringContaining('This product changed'));
  });

  it.each([true, false])('shows a save error when no rows were written and the original row is readable = %s', async (readable) => {
    H.mutationResults = [{ data: [], error: null }];
    render(<MemoryRouter><LabelDataQuality /></MemoryRouter>);
    const input = await screen.findByLabelText('Corrected EPA registration for Callisto Herbicide');
    fireEvent.change(input, { target: { value: '264-849' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());

    if (!readable) H.products = [];
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Save failed:/)).toBeInTheDocument();
    expect(H.toast).not.toHaveBeenCalledWith('error', expect.stringContaining('This product changed'));
    expect(screen.getByText('Dividend XL')).toBeInTheDocument();
    expect(H.logActivity).not.toHaveBeenCalled();
  });

  it('ignores runs cached before raw EPA values distinguished null from an empty string', async () => {
    sessionStorage.setItem('crx-label-data-quality-run-v1', sessionStorage.getItem(CACHE_KEY) ?? '');
    sessionStorage.removeItem(CACHE_KEY);
    render(<MemoryRouter><LabelDataQuality /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Run EPA check' });
    expect(screen.queryByLabelText('Corrected EPA registration for Callisto Herbicide')).not.toBeInTheDocument();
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
  epaRegistrationDb?: string,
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
      ...(epaRegistrationDb === undefined ? {} : { epaRegistrationDb }),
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
