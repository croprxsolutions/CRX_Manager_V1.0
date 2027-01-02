import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Recipe item units are a PICKER, not free text.
 *
 * A recipe seeds a blend ticket, and the blend validator bills off rate_per_acre in the
 * item's unit — so a unit the conversion table does not contain is a money-shaped defect,
 * not a cosmetic one. These tests pin (a) that the control is a <select> restricted to
 * real unit_conversions rows, (b) that it filters to the product's liquid/dry form, and
 * (c) that a blank unit caused by a failed unit fetch blocks the save instead of being
 * written through.
 */

const { mockFrom, mockRpc, mockToast, mockSentryCaptureException } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockSentryCaptureException: vi.fn(),
}));

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => chain;
  for (const name of ['select', 'eq', 'is', 'in', 'order', 'range', 'limit', 'update', 'maybeSingle']) chain[name] = method;
  const promise = Promise.resolve(result);
  chain.then = promise.then.bind(promise);
  chain.catch = promise.catch.bind(promise);
  chain.finally = promise.finally.bind(promise);
  return chain;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: (...args: unknown[]) => Object.assign(Promise.resolve(mockRpc(...args)), { abortSignal() { return this; } }) },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((value) => value),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'actor-1' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'idem', resetKey: vi.fn() }),
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mockSentryCaptureException } }));

import BlendRecipes from './BlendRecipes';

const LIQUID_PRODUCT = { id: 'prod-liquid', product_name: 'Liquid Product', product_form: 'liquid', is_active: true };
const DRY_PRODUCT = { id: 'prod-dry', product_name: 'Dry Product', product_form: 'dry', is_active: true };

// Shape mirrors the live unit_conversions rows verified 2026-08-23 (note 'Gal', not 'gal').
const UNIT_ROWS = [
  { id: 'u-ea', unit: 'Ea', factor_oz: 1, unit_type: 'both', notes: null },
  { id: 'u-gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid', notes: null },
  { id: 'u-oz', unit: 'oz', factor_oz: 1, unit_type: 'liquid', notes: null },
  { id: 'u-lb', unit: 'Lb', factor_oz: 16, unit_type: 'dry', notes: null },
];

const BLANK_UNIT_RECIPE = {
  id: 'recipe-1',
  name: 'Legacy Recipe',
  description: null,
  recipe_type: 'generic',
  crop_type: null,
  timing: null,
  created_by: null,
  deleted_at: null,
  items: [{ count: 1 }],
};

function mockTables(overrides: {
  unitError?: Error; recipes?: unknown[]; recipeItems?: unknown[]; products?: unknown[]; productError?: { message: string };
} = {}) {
  mockFrom.mockImplementation((table: string) => {
    if (table === 'blend_recipes') return buildChain({ data: overrides.recipes ?? [], error: null });
    if (table === 'blend_recipe_items') return buildChain({ data: overrides.recipeItems ?? [], error: null });
    if (table === 'products') {
      return overrides.productError
        ? buildChain({ data: null, error: overrides.productError })
        : buildChain({ data: overrides.products ?? [LIQUID_PRODUCT, DRY_PRODUCT], error: null });
    }
    if (table === 'unit_conversions') {
      return overrides.unitError
        ? buildChain({ data: null, error: Object.assign(overrides.unitError, { message: overrides.unitError.message }) })
        : buildChain({ data: UNIT_ROWS, error: null });
    }
    return buildChain({ data: [], error: null });
  });
}

/** Open the New Recipe editor and add one blank product row. */
async function openNewRecipeWithOneItem() {
  fireEvent.click(await screen.findByRole('button', { name: /New Recipe/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Add Product/ }));
}

beforeEach(() => window.sessionStorage.clear());

describe('BlendRecipes unit picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTables();
  });

  it('offers only real unit_conversions units, filtered to the selected product form', async () => {
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();

    const unitSelect = await screen.findByLabelText(/^Unit for product 1$/);
    // It is a <select>, not a text box: there is no longer any way to type a unit.
    expect(unitSelect.tagName).toBe('SELECT');

    // No product picked yet → form is unknown, so every unit stays offered.
    expect(within(unitSelect).getByRole('option', { name: 'Gal' })).toBeInTheDocument();
    expect(within(unitSelect).getByRole('option', { name: 'Lb' })).toBeInTheDocument();

    const productSelect = screen.getByRole('combobox', { name: 'Product 1' });

    fireEvent.change(productSelect, { target: { value: DRY_PRODUCT.id } });
    const dryUnitSelect = await screen.findByLabelText(/^Unit for Dry Product$/);
    await waitFor(() => expect(within(dryUnitSelect).queryByRole('option', { name: 'oz' })).toBeNull());
    expect(within(dryUnitSelect).getByRole('option', { name: 'Lb' })).toBeInTheDocument();
    expect(within(dryUnitSelect).getByRole('option', { name: 'Ea' })).toBeInTheDocument();

    fireEvent.change(productSelect, { target: { value: LIQUID_PRODUCT.id } });
    const liquidUnitSelect = await screen.findByLabelText(/^Unit for Liquid Product$/);
    await waitFor(() => expect(within(liquidUnitSelect).queryByRole('option', { name: 'Lb' })).toBeNull());
    expect(within(liquidUnitSelect).getByRole('option', { name: 'Gal' })).toBeInTheDocument();
  });

  it('keeps the product id when a product is picked', async () => {
    mockRpc.mockResolvedValue({ data: { recipe_id: 'r-1', created: true }, error: null });
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();

    fireEvent.change(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/), { target: { value: 'New Blend' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
    fireEvent.change(await screen.findByLabelText(/^Unit for Liquid Product$/), { target: { value: 'Gal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));

    // Regression guard: the product <select> fires two updateItem calls in one handler.
    // While updateItem copied the `editItems` closure, the second call (product_name)
    // discarded the first (product_id) and the recipe saved with an EMPTY product id.
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.objectContaining({
      p_items: [expect.objectContaining({ product_id: LIQUID_PRODUCT.id, product_name: 'Liquid Product' })],
    })));
  });

  describe('the price box', () => {
    async function saveWithPrice(price: string) {
      mockRpc.mockResolvedValue({ data: { recipe_id: 'r-1', created: true }, error: null });
      render(<BlendRecipes />);
      await openNewRecipeWithOneItem();
      fireEvent.change(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/), { target: { value: 'New Blend' } });
      fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
      fireEvent.change(await screen.findByLabelText(/^Unit for Liquid Product$/), { target: { value: 'Gal' } });
      fireEvent.change(screen.getByPlaceholderText('$/unit'), { target: { value: price } });
      fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));
    }

    it.each(['12.3.4', '1e5', 'abc', '12-', '-5', '12,50'])('refuses %j by name and saves nothing, instead of guessing or saving zero', async (price) => {
      await saveWithPrice(price);
      expect(mockToast).toHaveBeenCalledWith('error', 'Liquid Product price: Enter a positive amount, such as $125.00.');
      expect(mockRpc).not.toHaveBeenCalled();
      expect(screen.getByPlaceholderText('$/unit')).toHaveValue(price);
    });

    it('still refuses a fraction of a cent with its own message', async () => {
      await saveWithPrice('12.345');
      expect(mockToast).toHaveBeenCalledWith('error', 'Liquid Product price: Enter an amount with no more than two decimal places.');
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it.each([['', 0], ['0', 0], ['12.50', 1250], ['$1,234.56', 123456]])('saves %j as %d cents', async (price, cents) => {
      await saveWithPrice(price as string);
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.objectContaining({
        p_items: [expect.objectContaining({ price_per_unit_cents: cents })],
      })));
    });
  });

  it('seeds a new item with NO unit, so no default can slip past the save guard', async () => {
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();

    const unitSelect = await screen.findByLabelText(/^Unit for product 1$/) as HTMLSelectElement;
    // The seed was 'gal' (a value unit_conversions does not even contain) and then 'Gal'.
    // Both were wrong for the same reason: a NON-BLANK seed is invisible to a blank-only
    // save guard, so during a unit-list outage the guess itself got saved — a liquid unit
    // riding along on a dry product. Blank forces a deliberate pick.
    expect(unitSelect.value).toBe('');
  });

  it('clears a unit the newly picked product form cannot offer', async () => {
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();

    // With no product picked, every unit is on offer — choose a LIQUID one.
    fireEvent.change(await screen.findByLabelText(/^Unit for product 1$/), { target: { value: 'Gal' } });
    expect((screen.getByLabelText(/^Unit for product 1$/) as HTMLSelectElement).value).toBe('Gal');

    // Switching to a dry product used to leave 'Gal' selected as a grandfathered option, so
    // an operator who did not look saved a liquid unit on a dry product. Found by driving
    // the real screen in a browser, not by this suite.
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: DRY_PRODUCT.id } });

    const unitSelect = await screen.findByLabelText(/^Unit for Dry Product$/) as HTMLSelectElement;
    expect(unitSelect.value).toBe('');
    expect(within(unitSelect).queryByRole('option', { name: 'Gal' })).toBeNull();
  });

  it('keeps a unit the newly picked product form still offers', async () => {
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();
    fireEvent.change(await screen.findByLabelText(/^Unit for product 1$/), { target: { value: 'Gal' } });

    // 'Gal' is valid for a liquid product, so the pick must survive — the clear only fires
    // when the unit genuinely no longer fits.
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
    const unitSelect = await screen.findByLabelText(/^Unit for Liquid Product$/) as HTMLSelectElement;
    expect(unitSelect.value).toBe('Gal');
  });

  it('does not clear a stored unit while the unit list is unavailable', async () => {
    mockTables({
      unitError: new Error('unit_conversions unavailable'),
      recipes: [BLANK_UNIT_RECIPE],
      recipeItems: [{
        id: 'item-1', product_id: LIQUID_PRODUCT.id, quantity: 2, unit: 'Gal', rate_per_acre: 1,
        price_per_unit_cents: null, sort_order: 0, notes: null, product: { product_name: 'Liquid Product' },
      }],
    });
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Legacy Recipe'));
    await screen.findByLabelText(/^Unit for Liquid Product$/); // editor is open

    // During an outage isKnownUnit is false for EVERYTHING, so an unguarded clear would
    // wipe a perfectly good stored unit on any product change. It must not.
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: DRY_PRODUCT.id } });
    const unitSelect = await screen.findByLabelText(/^Unit for Dry Product$/) as HTMLSelectElement;
    expect(unitSelect.value).toBe('Gal');
  });

  it('refuses to save a blank unit when the unit list failed to load', async () => {
    mockTables({
      unitError: new Error('unit_conversions unavailable'),
      recipes: [BLANK_UNIT_RECIPE],
      // A stored item whose unit is blank — the case the picker cannot repair while the
      // conversion list is unavailable.
      recipeItems: [{
        id: 'item-1',
        product_id: LIQUID_PRODUCT.id,
        quantity: 2,
        unit: '',
        rate_per_acre: 1,
        price_per_unit_cents: null,
        sort_order: 0,
        notes: null,
        product: { product_name: 'Liquid Product' },
      }],
    });
    render(<BlendRecipes />);

    fireEvent.click(await screen.findByText('Legacy Recipe'));
    const unitSelect = await screen.findByLabelText(/^Unit for Liquid Product$/) as HTMLSelectElement;
    expect(unitSelect.value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    // Names the real cause (a failed load) rather than blaming the operator for a blank
    // they had no way to fill.
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'Units could not be loaded, so a unit is still blank. Refresh and retry before saving.',
    ));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('refuses to save a new item during an outage, where the seed used to slip through', async () => {
    mockTables({ unitError: new Error('unit_conversions unavailable') });
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();
    fireEvent.change(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/), { target: { value: 'New Blend' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));

    // The hole CodeRabbit found on PR #447: the item was seeded with a NON-BLANK unit, the
    // save guard only looked for blanks, and the outage meant the operator could not correct
    // it — so the seeded liquid unit saved onto whatever product was chosen.
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'Units could not be loaded, so a unit is still blank. Refresh and retry before saving.',
    ));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('refuses to save a blank unit even when the list is healthy', async () => {
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();
    fireEvent.change(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/), { target: { value: 'New Blend' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));

    // A recipe bills off rate_per_acre and a blank unit still bills, so "saved but
    // unpriceable" is exactly what this screen exists to prevent. Free text allowed a blank;
    // the picker does not.
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Pick a unit for Liquid Product.'));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('refuses to save a stored unit the product form cannot use', async () => {
    mockTables({
      recipes: [BLANK_UNIT_RECIPE],
      // A dry product carrying a liquid unit. UnitSelect grandfathers it so re-saving cannot
      // silently blank it — but grandfathering must not mean the save is allowed to keep it.
      recipeItems: [{
        id: 'item-1', product_id: DRY_PRODUCT.id, quantity: 2, unit: 'Gal', rate_per_acre: 1,
        price_per_unit_cents: null, sort_order: 0, notes: null, product: { product_name: 'Dry Product' },
      }],
    });
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Legacy Recipe'));
    await screen.findByLabelText(/^Unit for Dry Product$/);

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error', '"Gal" is not a unit Dry Product can use. Pick one from the list.',
    ));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('refuses to save while an item\'s product has not loaded, instead of assuming any unit fits', async () => {
    mockTables({
      // Products empty: the load-order case where an existing recipe opens before
      // fetchProducts returns. A product that has since been deactivated behaves the same.
      products: [],
      recipes: [BLANK_UNIT_RECIPE],
      recipeItems: [{
        id: 'item-1', product_id: DRY_PRODUCT.id, quantity: 2, unit: 'Gal', rate_per_acre: 1,
        price_per_unit_cents: null, sort_order: 0, notes: null, product: { product_name: 'Dry Product' },
      }],
    });
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Legacy Recipe'));
    await screen.findByLabelText(/^Unit for Dry Product$/);

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    // Third instance of one bug shape in this PR: absent data collapsing to null, and null
    // meaning "no restriction". An unresolved product must not read as a form-agnostic one,
    // or a liquid unit rides through on a dry product.
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'Product details for Dry Product have not loaded yet, so its unit cannot be checked. Try saving again in a moment.',
    ));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('does not block a save when the unit list loaded fine', async () => {
    mockRpc.mockResolvedValue({ data: { recipe_id: 'r-1', created: true }, error: null });
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();

    fireEvent.change(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/), { target: { value: 'New Blend' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
    fireEvent.change(await screen.findByLabelText(/^Unit for Liquid Product$/), { target: { value: 'Gal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));

    // A healthy list must never produce a "refresh and retry" message; the save proceeds.
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.objectContaining({
      p_items: [expect.objectContaining({ unit: 'Gal' })],
    })));
    expect(mockToast).not.toHaveBeenCalledWith(
      'error',
      'Units could not be loaded, so a unit is still blank. Refresh and retry before saving.',
    );
    expect(mockToast).not.toHaveBeenCalledWith('error', 'Units are still loading. Try saving again in a moment.');
  });

  it('refuses a third decimal in a quantity, so 0.085 is never saved as the 0.09 the database would keep', async () => {
    mockRpc.mockResolvedValue({ data: { recipe_id: 'r-1', created: true }, error: null });
    render(<BlendRecipes />);
    await openNewRecipeWithOneItem();

    fireEvent.change(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/), { target: { value: 'New Blend' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
    fireEvent.change(await screen.findByLabelText(/^Unit for Liquid Product$/), { target: { value: 'Gal' } });
    const qty = screen.getByPlaceholderText<HTMLInputElement>('Qty');
    fireEvent.change(qty, { target: { value: '0.08' } });
    fireEvent.change(qty, { target: { value: '0.085' } });
    fireEvent.change(qty, { target: { value: '1e-3' } });
    expect(qty.value).toBe('0.08');
    fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.objectContaining({
      p_items: [expect.objectContaining({ quantity: 0.08 })],
    })));
  });
});

describe('BlendRecipes product list (Goal 4 part 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('a failed product read blocks adding items and saving instead of offering a short list', async () => {
    mockTables({ productError: { message: 'connection reset' } });
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByRole('button', { name: /New Recipe/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Products could not be loaded');
    expect(screen.getByRole('button', { name: /Add Product/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create Recipe' })).toBeDisabled();
    expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load products: connection reset');
    expect(mockRpc).not.toHaveBeenCalled();
  });
});

describe('BlendRecipes editor open order (#2918)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the recipe opened last, even when the earlier recipe\'s ingredients arrive later', async () => {
    const recipeA = { ...BLANK_UNIT_RECIPE, id: 'recipe-a', name: 'Recipe A' };
    const recipeB = { ...BLANK_UNIT_RECIPE, id: 'recipe-b', name: 'Recipe B' };
    const itemFor = (recipeId: string, product: typeof LIQUID_PRODUCT) => ({
      id: `item-${recipeId}`, product_id: product.id, quantity: 1, unit: 'Ea', rate_per_acre: product === DRY_PRODUCT ? 7 : 1,
      price_per_unit_cents: null, sort_order: 0, notes: null, product: { product_name: product.product_name },
    });
    mockRpc.mockResolvedValue({ data: { recipe_id: recipeB.id, created: false }, error: null });
    // Hold each recipe's ingredient read until the test releases it.
    const release: Record<string, () => void> = {};
    mockTables({ recipes: [recipeA, recipeB] });
    const baseFrom = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipe_items') return baseFrom(table);
      let recipeId = '';
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = (_col: string, value: string) => { recipeId = value; return chain; };
      chain.order = () => new Promise((resolve) => {
        const product = recipeId === recipeA.id ? LIQUID_PRODUCT : DRY_PRODUCT;
        release[recipeId] = () => resolve({ data: [itemFor(recipeId, product)], error: null });
      });
      return chain;
    });

    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Recipe A'));
    fireEvent.click(await screen.findByText('Recipe B'));
    await waitFor(() => expect(release[recipeB.id]).toBeDefined());

    await act(async () => { release[recipeB.id](); });
    await screen.findByLabelText(/^Unit for Dry Product$/);
    await act(async () => { release[recipeA.id](); });

    // Recipe A's late reply used to replace Recipe B's ingredients under Recipe B's name,
    // so a save wrote Recipe A's products onto Recipe B.
    expect(screen.queryByLabelText(/^Unit for Liquid Product$/)).toBeNull();
    expect(screen.getByLabelText(/^Unit for Dry Product$/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/)).toHaveValue('Recipe B');

    // The save must carry Recipe B's own id, product and rate.
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.objectContaining({
      p_recipe_id: recipeB.id, p_name: 'Recipe B',
      p_items: [expect.objectContaining({ product_id: DRY_PRODUCT.id, rate_per_acre: 7 })],
    })));
  });

  it('does not reopen the editor when a recipe\'s ingredients arrive after Cancel', async () => {
    const release: Record<string, () => void> = {};
    mockTables({ recipes: [BLANK_UNIT_RECIPE] });
    const baseFrom = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipe_items') return baseFrom(table);
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => new Promise((resolve) => {
        release.items = () => resolve({ data: [], error: null });
      });
      return chain;
    });

    render(<BlendRecipes />);
    // Open a new recipe, then open the saved one, then cancel before its ingredients load.
    fireEvent.click(await screen.findByRole('button', { name: /New Recipe/ }));
    fireEvent.click(await screen.findByText('Legacy Recipe'));
    await waitFor(() => expect(release.items).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await act(async () => { release.items(); });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe('BlendRecipes editor while a recipe loads or saves (#2918, Sol r1)', () => {
  const recipeA = { ...BLANK_UNIT_RECIPE, id: 'recipe-a', name: 'Recipe A' };
  const recipeB = { ...BLANK_UNIT_RECIPE, id: 'recipe-b', name: 'Recipe B' };
  const itemA = {
    id: 'item-a', product_id: LIQUID_PRODUCT.id, quantity: 1, unit: 'Gal', rate_per_acre: 1,
    price_per_unit_cents: null, sort_order: 0, notes: null, product: { product_name: LIQUID_PRODUCT.product_name },
  };
  let release: Record<string, (reply?: { data: unknown; error: unknown }) => void>;
  let rejectRead: Record<string, (reason: unknown) => void>;

  beforeEach(() => {
    vi.clearAllMocks();
    release = {};
    rejectRead = {};
    mockTables({ recipes: [recipeA, recipeB] });
    const baseFrom = mockFrom.getMockImplementation()!;
    // Recipe A's ingredients arrive at once; Recipe B's wait until the test releases them.
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipe_items') return baseFrom(table);
      let recipeId = '';
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = (_col: string, value: string) => { recipeId = value; return chain; };
      chain.order = () => (recipeId === recipeA.id
        ? Promise.resolve({ data: [itemA], error: null })
        : new Promise((resolve, reject) => {
          release[recipeId] = (reply) => resolve(reply ?? { data: [], error: null });
          rejectRead[recipeId] = reject;
        }));
      return chain;
    });
  });

  async function openAThenB() {
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Recipe A'));
    await screen.findByLabelText(/^Unit for Liquid Product$/);
    fireEvent.click(screen.getByText('Recipe B'));
    await waitFor(() => expect(release[recipeB.id]).toBeDefined());
  }

  it('shows no ingredients and blocks Save and Add Product while the opened recipe loads', async () => {
    await openAThenB();
    expect(screen.queryByLabelText(/^Unit for Liquid Product$/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Add Product/ })).toBeDisabled();
    expect(mockRpc).not.toHaveBeenCalled();

    await act(async () => { release[recipeB.id](); });
    expect(screen.getByRole('button', { name: 'Save Changes' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /Add Product/ })).not.toBeDisabled();
  });

  it('closes the editor when the opened recipe\'s ingredients fail to load', async () => {
    await openAThenB();
    await act(async () => { release[recipeB.id]({ data: null, error: { message: 'timeout' } }); });
    expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load recipe items: timeout');
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('keeps the editor open and locked while a save runs, then closes it', async () => {
    let finishSave: (v: unknown) => void = () => {};
    mockRpc.mockImplementation(() => new Promise((r) => { finishSave = r; }));
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Recipe A'));
    await screen.findByLabelText(/^Unit for Liquid Product$/);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(1));

    // Cancel and Add Product wait for the save, so a late result never lands on a newer editor
    // and nothing added during the save is silently dropped.
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Add Product/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(document.querySelector('[role="dialog"] > [aria-hidden="true"]')!);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/)).toHaveValue('Recipe A');

    await act(async () => { finishSave({ data: { recipe_id: recipeA.id, created: false }, error: null }); });
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
  });

  it('opens the editor at once, so a slow recipe can be abandoned with Cancel', async () => {
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Recipe B'));
    await waitFor(() => expect(release[recipeB.id]).toBeDefined());
    expect(screen.getByPlaceholderText(/Corn Pre-Emerge Standard/)).toHaveValue('Recipe B');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => { release[recipeB.id](); });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  const nameBox = () => screen.getByPlaceholderText(/Corn Pre-Emerge Standard/);
  const itemFields = () => [
    screen.getByRole('combobox', { name: 'Product 1' }), screen.getByLabelText(/^Unit for Liquid Product$/),
    screen.getByPlaceholderText('Qty'), screen.getByPlaceholderText('Rate/ac'), screen.getByPlaceholderText('$/unit'),
  ];
  /** Opens Recipe A, renames it and clicks Save; the test answers the save by hand. */
  async function saveRenamedA() {
    let finish: (reply: unknown) => void = () => {};
    mockRpc.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Recipe A'));
    await screen.findByLabelText(/^Unit for Liquid Product$/);
    fireEvent.change(nameBox(), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(1));
    return (reply: unknown) => act(async () => { finish(reply); });
  }

  it('locks every field while a save runs, and a failed save unlocks them with the typing kept (#3139)', async () => {
    const answer = await saveRenamedA();
    const fields = [nameBox(), screen.getByPlaceholderText('Optional description...'), ...itemFields()];
    fields.forEach((field) => expect(field).toBeDisabled());

    await answer({ data: null, error: { code: 'P0001', message: 'Name already used' } });
    fields.forEach((field) => expect(field).toBeEnabled());
    expect(nameBox()).toHaveValue('Renamed');
  });

  /** Answers the open save with a lost reply; the lookups then answer `state`. */
  async function loseReply(answer: (reply: unknown) => Promise<void>, state: string, recordId?: string) {
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === 'get_request_status'
      ? { data: { state, record_id: recordId }, error: null } : { data: { recipe_id: recipeA.id, created: false }, error: null }));
    await answer({ data: null, error: new TypeError('Failed to fetch') });
  }
  const saves = () => mockRpc.mock.calls.filter(([name]) => name === 'save_blend_recipe').map(([, args]) => args);

  it('a lost reply for a save that went through closes the editor as saved, without a second save', async () => {
    await loseReply(await saveRenamedA(), 'saved', recipeA.id);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Recipe updated'));
    expect(screen.queryByPlaceholderText(/Corn Pre-Emerge Standard/)).toBeNull();
    expect(saves()).toHaveLength(1);
  });

  it('a save nobody can confirm locks the editor, and Try again sends the very same request', async () => {
    await loseReply(await saveRenamedA(), 'not_found');
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 8_000 });
    // The page moves the focus in an effect, a moment after the button shows its new words.
    await waitFor(() => expect(retry).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent("We can't tell yet whether this recipe saved.");
    expect(nameBox()).toBeDisabled();
    expect(nameBox()).toHaveValue('Renamed');
    expect(mockToast).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Recipe updated'));
    expect(saves()).toHaveLength(2);
    expect(saves()[1]).toEqual(saves()[0]);
  }, 15_000);

  it('reopened after a lost reply, it says so, and different content asks before saving', async () => {
    await loseReply(await saveRenamedA(), 'not_found');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByText('Recipe A'));
    await screen.findByLabelText(/^Unit for Liquid Product$/);
    expect(screen.getByRole('alert')).toHaveTextContent('may have gone through');
    fireEvent.change(nameBox(), { target: { value: 'Another name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByRole('button', { name: 'Save anyway' });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('it could arrive later and replace this one');
    await waitFor(() => expect(screen.getByRole('alertdialog')).toContainElement(document.activeElement as HTMLElement));
    // Escape answers the question only: the editor and what was typed stay.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(nameBox()).toHaveValue('Another name');
    expect(saves()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1].p_idempotency_key).not.toBe(saves()[0].p_idempotency_key);
  });

  it('opens no other recipe while a save runs (#3139)', async () => {
    const answer = await saveRenamedA();
    const reads = () => mockFrom.mock.calls.filter(([table]) => table === 'blend_recipe_items').length;
    const before = reads();
    fireEvent.click(screen.getByText('Recipe A'));
    fireEvent.click(screen.getByText('Recipe B'));
    fireEvent.click(screen.getByRole('button', { name: /New Recipe/ }));
    expect(reads()).toBe(before);
    expect(nameBox()).toHaveValue('Renamed');
    expect(mockToast).toHaveBeenCalledWith('info', 'A recipe is still saving. Open another one when it finishes.');

    await answer({ data: { recipe_id: recipeA.id, created: false }, error: null });
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
  });

  it('offers no pre-save rows to reopen when the list cannot be read again after a save (#3139)', async () => {
    const answer = await saveRenamedA();
    const working = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => (table === 'blend_recipes'
      ? buildChain({ data: null, error: { message: 'timeout' } }) : working(table)));
    await answer({ data: { recipe_id: recipeA.id, created: false }, error: null });
    const retry = await screen.findByRole('button', { name: /try again/i });
    expect(screen.queryByText('Recipe A')).toBeNull();

    mockFrom.mockImplementation(working);
    fireEvent.click(retry);
    expect(await screen.findByText('Recipe A')).toBeInTheDocument();
  });

  it('reads the list again after a save whose reply was lost, before the recipe can be reopened (#3139)', async () => {
    const answer = await saveRenamedA();
    // The save went through, but its reply never arrived.
    const working = mockFrom.getMockImplementation()!;
    let listReply: () => void = () => {};
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipes') return working(table);
      const chain: Record<string, unknown> = {};
      for (const name of ['select', 'is']) chain[name] = () => chain;
      chain.order = () => new Promise((resolve) => {
        listReply = () => resolve({ data: [{ ...recipeA, name: 'Renamed' }, recipeB], error: null });
      });
      return chain;
    });
    await answer({ data: null, error: new TypeError('Failed to fetch') });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Recipe A')).toBeNull();

    await act(async () => { listReply(); });
    fireEvent.click(await screen.findByText('Renamed'));
    await screen.findByLabelText(/^Unit for Liquid Product$/);
    expect(nameBox()).toHaveValue('Renamed');
  });

  it.each([
    ['arrives', { data: [recipeA, recipeB], error: null }],
    ['fails', { data: null, error: { message: 'timeout' } }],
  ])('ignores an older list read that %s after a newer one started (#3139)', async (_how, olderReply) => {
    const answer = await saveRenamedA();
    const working = mockFrom.getMockImplementation()!;
    const listReplies: Array<(reply: unknown) => void> = [];
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipes') return working(table);
      const chain: Record<string, unknown> = {};
      for (const name of ['select', 'is']) chain[name] = () => chain;
      chain.order = () => new Promise((resolve) => { listReplies.push(resolve); });
      return chain;
    });
    // Two list reads overlap: one from closing after a failed save, one from the New Recipe saved meanwhile.
    await answer({ data: null, error: new TypeError('Failed to fetch') });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: /New Recipe/ }));
    fireEvent.change(nameBox(), { target: { value: 'Second' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Product/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Product 1' }), { target: { value: LIQUID_PRODUCT.id } });
    fireEvent.change(await screen.findByLabelText(/^Unit for Liquid Product$/), { target: { value: 'Gal' } });
    mockRpc.mockResolvedValue({ data: { recipe_id: 'recipe-c', created: true }, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Create Recipe' }));
    await waitFor(() => expect(listReplies).toHaveLength(2));
    mockToast.mockClear();
    mockSentryCaptureException.mockClear();

    await act(async () => { listReplies[0](olderReply); });
    expect(screen.queryByText('Recipe A')).toBeNull();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockSentryCaptureException).not.toHaveBeenCalled();

    await act(async () => { listReplies[1]({ data: [{ ...recipeA, name: 'Renamed' }], error: null }); });
    expect(await screen.findByText('Renamed')).toBeInTheDocument();
  });

  it('offers Try again when the list read is rejected, instead of loading forever (#3139)', async () => {
    const working = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipes') return working(table);
      const chain: Record<string, unknown> = {};
      for (const name of ['select', 'is']) chain[name] = () => chain;
      chain.order = () => Promise.reject(new TypeError('Failed to fetch'));
      return chain;
    });
    render(<BlendRecipes />);
    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load recipes');
    expect(mockSentryCaptureException).toHaveBeenCalledWith(expect.any(TypeError));
  });

  it('says the products are loading and locks the details until they arrive (#3139)', async () => {
    await openAThenB();
    expect(screen.getByText('Loading this recipe’s products…')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('No products added yet')).toBeNull();
    expect(nameBox()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();

    await act(async () => { release[recipeB.id](); });
    expect(screen.queryByText('Loading this recipe’s products…')).toBeNull();
    expect(screen.getByText('No products added yet')).toBeInTheDocument();
    expect(nameBox()).toBeEnabled();
  });

  it('closes the editor with a message when the ingredient read is rejected (#3139)', async () => {
    await openAThenB();
    await act(async () => { rejectRead[recipeB.id](new TypeError('Failed to fetch')); });
    expect(mockToast).toHaveBeenCalledWith('error', 'Failed to load recipe items: Failed to fetch');
    expect(mockSentryCaptureException).toHaveBeenCalledWith(expect.any(TypeError),
      { tags: { source: 'fetch', action: 'load_recipe_items' } });
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
  });

  it('ignores a rejected read for a recipe that is no longer open (#3139)', async () => {
    await openAThenB();
    fireEvent.click(screen.getByText('Recipe A'));
    await screen.findByLabelText(/^Unit for Liquid Product$/);
    await act(async () => { rejectRead[recipeB.id](new TypeError('Failed to fetch')); });
    expect(nameBox()).toHaveValue('Recipe A');
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.anything());
  });

  it('gives focus back to Save when a save fails, so the keyboard stays in the editor (#3139)', async () => {
    const answer = await saveRenamedA();
    // Every control is locked, so Tab parks the focus on the dialog itself.
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Save Changes' })).not.toHaveFocus();
    await answer({ data: null, error: { code: 'P0001', message: 'Name already used' } });
    expect(screen.getByRole('button', { name: 'Save Changes' })).toHaveFocus();
  });

  it('shows no recipe error after the user has left the page (#3139)', async () => {
    const working = mockFrom.getMockImplementation()!;
    let failList: (reason: unknown) => void = () => {};
    const page = render(<BlendRecipes />);
    fireEvent.click(await screen.findByText('Recipe B'));
    await waitFor(() => expect(rejectRead[recipeB.id]).toBeDefined());
    page.unmount();
    await act(async () => { rejectRead[recipeB.id](new TypeError('Failed to fetch')); });

    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipes') return working(table);
      const chain: Record<string, unknown> = {};
      for (const name of ['select', 'is']) chain[name] = () => chain;
      chain.order = () => new Promise((_resolve, reject) => { failList = reject; });
      return chain;
    });
    render(<BlendRecipes />).unmount();
    await act(async () => { failList(new TypeError('Failed to fetch')); });
    expect(mockToast).not.toHaveBeenCalled();
  });
});
