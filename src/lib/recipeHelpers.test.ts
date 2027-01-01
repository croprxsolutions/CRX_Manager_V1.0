import { describe, it, expect, beforeEach } from 'vitest';
import {
  recipeItemToChemRowSeed,
  chemRowToRecipeItem,
  chemRowsToRecipeItems,
  recipeItemDefect,
  getLastRecipeId,
  setLastRecipeId,
  type RecipeItemSource,
} from './recipeHelpers';
import type { BlendRecipeItem, Product } from '../types';

const PROD_ID = '11111111-1111-4111-8111-111111111111';

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: PROD_ID,
    product_name: 'Roundup',
    sku: null,
    category: null,
    vendor: 'Bayer',
    manufacturer: null,
    container_size: null,
    unit_size: 'gal',
    epa_registration: null,
    is_rup: false,
    signal_word: null,
    rei_hours: 12,
    phi_days: 7,
    product_form: null,
    inventory_unit: null,
    container_unit: null,
    container_type: null,
    current_cost: 5, // $5.00 -> 500 cents
    cost_updated_date: null,
    tier1_price: 8, // $8.00 -> 800 cents
    tier1_margin: null,
    tier1_gross_margin: null,
    tier2_price: 7,
    tier2_margin: null,
    tier2_gross_margin: null,
    tier3_price: 6,
    tier3_margin: null,
    tier3_gross_margin: null,
    tier1_price_per_acre: null,
    tier2_price_per_acre: null,
    tier3_price_per_acre: null,
    suggested_rate: null,
    rate_per_acre: null,
    rate_unit: 'pt/ac',
    notes: null,
    internal_notes: null,
    is_active: true,
    created_at: '',
    updated_at: '',
    ...overrides,
  } as Product;
}

function recipeItem(overrides: Partial<BlendRecipeItem> = {}): BlendRecipeItem {
  return {
    id: 'r1',
    recipe_id: 'rec1',
    product_id: PROD_ID,
    product_name: 'Roundup',
    quantity: 50,
    unit: 'gal',
    rate_per_acre: 2,
    sort_order: 0,
    notes: null,
    price_per_unit_cents: 0,
    created_at: '',
    ...overrides,
  } as BlendRecipeItem;
}

describe('recipeItemToChemRowSeed', () => {
  it('maps products/rates/units from the recipe item and product', () => {
    const seed = recipeItemToChemRowSeed(recipeItem(), product(), 1);
    expect(seed.product_id).toBe(PROD_ID);
    expect(seed.product_name).toBe('Roundup');
    expect(seed.quantity).toBe('50');
    expect(seed.unit).toBe('gal');
    expect(seed.rate_per_acre).toBe('2');
    // The recipe does not store its rate's unit, so the person picks it.
    expect(seed.rate_unit).toBe('');
    expect(seed.cost_per_unit_cents).toBe('500');
    expect(seed.vendor).toBe('Bayer');
    expect(seed.rei_hours).toBe('12');
    expect(seed.phi_days).toBe('7');
    expect(seed.driver).toBe('rate');
  });

  it('a total-only recipe line keeps its total and works out the rate in the usual unit', () => {
    const seed = recipeItemToChemRowSeed(recipeItem({ rate_per_acre: null }), product(), 1);
    expect(seed).toMatchObject({ quantity: '50', rate_per_acre: '', rate_unit: 'pt/ac', driver: 'qty' });
  });

  it('a total-only seed or each line takes the stock unit as its rate unit, the only one it can be rated in', () => {
    const fixedTotal = recipeItem({ rate_per_acre: null, unit: 'Unit' });
    for (const product_form of ['seed', 'each'] as const) {
      for (const rate_unit of [null, 'lb/ac']) {
        const units = product({ product_form, inventory_unit: 'Unit', unit_size: 'Unit', rate_unit });
        expect(recipeItemToChemRowSeed(fixedTotal, units, 1)).toMatchObject({ quantity: '50', unit: 'Unit', rate_unit: 'Unit', driver: 'qty' });
        // A total in another unit cannot be worked out from the stock unit, so nothing is made worse.
        expect(recipeItemToChemRowSeed(recipeItem({ rate_per_acre: null, unit: 'Lb' }), units, 1).rate_unit).toBe(rate_unit ?? '');
      }
    }
    // A rate stored without its unit is still asked for, and a liquid could be rated in several units.
    const seed = product({ product_form: 'seed', inventory_unit: 'Unit', rate_unit: null });
    expect(recipeItemToChemRowSeed(recipeItem({ unit: 'Unit' }), seed, 1).rate_unit).toBe('');
    const liquid = product({ product_form: 'liquid', inventory_unit: 'Gal', rate_unit: null });
    expect(recipeItemToChemRowSeed(recipeItem({ rate_per_acre: null }), liquid, 1).rate_unit).toBe('');
  });

  it('MONEY: carries the catalog cost into the recipe unit, blank when it cannot', () => {
    const perGal = product({ unit_size: 'pt', inventory_unit: 'Gal', product_form: 'liquid', current_cost: 12.8 });
    expect(recipeItemToChemRowSeed(recipeItem({ unit: 'qt' }), perGal, 1).cost_per_unit_cents).toBe('320');
    expect(recipeItemToChemRowSeed(recipeItem({ unit: 'lb' }), perGal, 1).cost_per_unit_cents).toBe('');
    expect(recipeItemToChemRowSeed(recipeItem({ unit: '' }), perGal, 1).cost_per_unit_cents).toBe('');
  });

  it('keeps a blank recipe unit blank instead of inventing one', () => {
    expect(recipeItemToChemRowSeed(recipeItem({ unit: '' }), product(), 1).unit).toBe('');
  });

  it('a recipe price overrides the tier default', () => {
    const seed = recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 1234 }), product(), 1);
    expect(seed.price_per_unit_cents).toBe('1234');
  });

  it('falls back to the customer tier price when the recipe has no price (never silently $0)', () => {
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), product(), 1).price_per_unit_cents).toBe('800');
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), product(), 2).price_per_unit_cents).toBe('700');
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), product(), 3).price_per_unit_cents).toBe('600');
  });

  it('MONEY: a missing tier-2/3 price falls back to tier 1, not $0', () => {
    const unpriced = { ...product(), tier2_price: null, tier3_price: null } as Product;
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), unpriced, 2).price_per_unit_cents).toBe('800');
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), unpriced, 3).price_per_unit_cents).toBe('800');
  });

  it('MONEY: a stated zero tier price stays zero, not the tier-1 price', () => {
    const free = { ...product(), tier3_price: 0 } as Product;
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), free, 3).price_per_unit_cents).toBe('0');
  });

  it('MONEY: a catalog price fills a recipe line only in the product\'s stock unit, blank otherwise', () => {
    const perGal = product({ unit_size: 'GAL', product_form: 'liquid', tier1_price: 12.8 });
    expect(recipeItemToChemRowSeed(recipeItem({ unit: 'gal', price_per_unit_cents: 0 }), perGal, 1).price_per_unit_cents).toBe('1280');
    // An oz line would need a rounded conversion: blank, so a price is typed.
    expect(recipeItemToChemRowSeed(recipeItem({ unit: 'oz', price_per_unit_cents: 0 }), perGal, 1).price_per_unit_cents).toBe('');
  });

  it('MONEY: leaves the price blank when neither the recipe nor the product states one', () => {
    const unpriced = product({ tier1_price: null, tier2_price: null, tier3_price: null });
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 0 }), unpriced, 2).price_per_unit_cents).toBe('');
    // A recipe price still overrides.
    expect(recipeItemToChemRowSeed(recipeItem({ price_per_unit_cents: 950 }), unpriced, 2).price_per_unit_cents).toBe('950');
  });

  it('tolerates a missing product (deleted/inactive) — falls back to recipe fields', () => {
    const seed = recipeItemToChemRowSeed(recipeItem(), undefined, 1);
    expect(seed.product_name).toBe('Roundup');
    expect(seed.unit).toBe('gal');
    expect(seed.cost_per_unit_cents).toBe('0');
    // No product -> no tier price: left blank so the job's save check asks for one, never a silent $0.
    expect(seed.price_per_unit_cents).toBe('');
    expect(seed.rate_unit).toBe('');
    expect(seed.vendor).toBe('');
  });
});

describe('chemRowToRecipeItem', () => {
  const row: RecipeItemSource = {
    product_id: PROD_ID,
    product_name: 'Roundup',
    quantity: '50',
    unit: 'gal',
    rate_per_acre: '2',
    price_per_unit_cents: '800',
  };

  it('maps a chem row to a recipe item payload', () => {
    expect(chemRowToRecipeItem(row)).toEqual({
      product_id: PROD_ID,
      product_name: 'Roundup',
      quantity: 50,
      unit: 'gal',
      rate_per_acre: 2,
      price_per_unit_cents: 800,
      notes: null,
    });
  });

  it('drops a row with no product', () => {
    expect(chemRowToRecipeItem({ ...row, product_id: '' })).toBeNull();
  });

  it('blank rate -> null; blank/invalid numbers -> 0', () => {
    const out = chemRowToRecipeItem({ ...row, rate_per_acre: '', quantity: '', price_per_unit_cents: '' });
    expect(out?.rate_per_acre).toBeNull();
    expect(out?.quantity).toBe(0);
    expect(out?.price_per_unit_cents).toBe(0);
  });

  it('never invents a unit', () => {
    expect(chemRowToRecipeItem({ ...row, unit: '' })?.unit).toBe('');
  });
});

describe('recipeItemDefect', () => {
  const row = {
    product_id: PROD_ID, product_name: 'Roundup', quantity: '20', unit: 'Gal', rate_per_acre: '32',
    rate_unit: 'fl oz/ac', price_per_unit_cents: '2700', driver: 'rate' as const,
  };
  it('refuses a total whose rate rounds to 0 on this job, as the job itself does', () => {
    const tiny = { ...row, quantity: '0.01', rate_per_acre: '0', rate_unit: 'gal', driver: 'qty' as const, recipe_total_only: true };
    expect(recipeItemDefect(tiny, 'liquid', undefined, '500')).toMatch(/rate too small to record/);
  });

  it('accepts a line the job could save, with or without a rate', () => {
    expect(recipeItemDefect(row, 'liquid', undefined, '80')).toBeNull();
    // The job reads 2700.0 as 2700 cents, and a customer-supplied line needs no price.
    expect(recipeItemDefect({ ...row, price_per_unit_cents: '2700.0' }, 'liquid', undefined, '80')).toBeNull();
    expect(recipeItemDefect({ ...row, price_per_unit_cents: '', customer_supplied: true }, 'liquid', undefined, '80')).toBeNull();
    expect(recipeItemDefect({ ...row, driver: 'qty', recipe_total_only: true }, 'liquid', undefined, '80')).toBeNull();
    expect(recipeItemDefect({ ...row, product_id: '', unit: '' }, 'liquid', undefined, '80')).toBeNull();
  });
  it('refuses a priced total the job itself could not save: nothing to check it against', () => {
    const totalOnly = { ...row, rate_per_acre: '', recipe_total_only: true };
    expect(recipeItemDefect({ ...totalOnly, driver: undefined }, 'liquid', undefined, '80')).toMatch(/no rate per acre/);
    expect(recipeItemDefect({ ...totalOnly, driver: 'qty' }, 'liquid', undefined, '0')).toMatch(/no acres/);
    // save_job checks a priced line the customer supplied too; with no price there is nothing to check.
    expect(recipeItemDefect({ ...totalOnly, driver: 'qty', customer_supplied: true }, 'liquid', undefined, '0')).toMatch(/no acres/);
    expect(recipeItemDefect({ ...totalOnly, driver: 'qty', customer_supplied: true, price_per_unit_cents: '' }, 'liquid', undefined, '0')).toBeNull();
  });
  it('MONEY: refuses a line the invoice would round to $0.00', () => {
    const ounce = { ...row, unit: 'fl oz', rate_per_acre: '0.01', quantity: '0.8', price_per_unit_cents: '1' };
    expect(recipeItemDefect(ounce, 'liquid', { inventory_unit: 'Gal' }, '80')).toBeNull();
    expect(recipeItemDefect({ ...ounce, rate_per_acre: '0.0063', quantity: '0.5' }, 'liquid', { inventory_unit: 'Gal' }, '80')).toMatch(/invoice bills it as 0\.0039 Gal/);
    expect(recipeItemDefect({ ...ounce, quantity: '0.5', customer_supplied: true }, 'liquid', { inventory_unit: 'Gal' }, '80')).toBeNull();
  });
  it('refuses a line whose numbers would mean something else on the next job', () => {
    expect(recipeItemDefect({ ...row, unit: '' }, 'liquid', undefined, '80')).toMatch(/Unit is blank/);
    expect(recipeItemDefect({ ...row, quantity: '', rate_per_acre: '' }, 'liquid', undefined, '80')).toMatch(/Total Applied is blank or 0/);
    expect(recipeItemDefect({ ...row, quantity: '0', driver: 'qty' }, 'liquid', undefined, '80')).toMatch(/Total Applied is blank or 0/);
    expect(recipeItemDefect({ ...row, rate_unit: '' }, 'liquid', undefined, '80')).toMatch(/rate has no unit/);
    expect(recipeItemDefect({ ...row, rate_unit: 'lb/ac' }, 'liquid', undefined, '80')).toMatch(/cannot be converted/);
    expect(recipeItemDefect({ ...row, rate_per_acre: '1e3' }, 'liquid', undefined, '80')).toMatch(/not a plain number/);
    expect(recipeItemDefect({ ...row, quantity: '-1' }, 'liquid', undefined, '80')).toMatch(/not a plain number/);
    expect(recipeItemDefect({ ...row, quantity: '1.00001' }, 'liquid', undefined, '80')).toMatch(/4 decimal/);
    expect(recipeItemDefect({ ...row, price_per_unit_cents: '27.5' }, 'liquid', undefined, '80')).toMatch(/whole number of cents/);
    expect(recipeItemDefect({ ...row, price_per_unit_cents: '' }, 'liquid', undefined, '80')).toMatch(/price is blank/);
    expect(recipeItemDefect({ ...row, rate_per_acre: '0', price_per_unit_cents: '0' }, 'liquid', undefined, '80')).toMatch(/rate is 0/);
  });
  it('refuses a unit with a hidden character, which the next job could not be saved with', () => {
    const hidden = String.fromCharCode(0x2060);
    for (const line of [{ ...row, unit: `Gal${hidden}` }, { ...row, rate_unit: `fl oz${hidden}/ac` }, { ...row, unit: `Gal${hidden}`, price_per_unit_cents: '0' }]) {
      expect(recipeItemDefect(line, 'liquid', { inventory_unit: 'Gal' }, '80')).toMatch(/character this system cannot read/);
    }
  });
  it('refuses a unit the product could never be invoiced in', () => {
    const mg = { ...row, unit: 'MG', rate_unit: 'MG/ac' };
    expect(recipeItemDefect(mg, 'dry', { inventory_unit: 'Lb' }, '80')).toMatch(/cannot be converted to Lb/);
    expect(recipeItemDefect(row, 'liquid', { inventory_unit: 'Gal' }, '80')).toBeNull();
  });
  it('MONEY: refuses a price and total that come to $0.00, as the job does', () => {
    expect(recipeItemDefect({ ...row, quantity: '0.1', price_per_unit_cents: '1' }, 'liquid', undefined, '80')).toMatch(/comes to \$0\.00/);
    expect(recipeItemDefect({ ...row, quantity: '0.1', price_per_unit_cents: '5' }, 'liquid', undefined, '80')).toBeNull();
    expect(recipeItemDefect({ ...row, quantity: '0.1', price_per_unit_cents: '0' }, 'liquid', undefined, '80')).toBeNull();
  });
  it('STOCK: a fixed total is saved without the rate the job worked out, and checked as a total', () => {
    const fixed = { ...row, driver: 'qty' as const, recipe_total_only: true };
    expect(chemRowsToRecipeItems([fixed])[0].rate_per_acre).toBeNull();
    expect(chemRowsToRecipeItems([{ ...fixed, recipe_total_only: false }])[0].rate_per_acre).toBe(Number(row.rate_per_acre));
    // Ordinary rounding is only allowed where the job works the total out again from the rate.
    expect(recipeItemDefect({ ...fixed, quantity: '20.3125' }, 'liquid', undefined, '80')).toMatch(/2 decimals/);
  });
  it('names the total PostgreSQL would store: a half rounds up', () => {
    expect(recipeItemDefect({ ...row, quantity: '0.045' }, 'liquid', undefined, '80')).toMatch(/would change 0\.045 Gal to 0\.05/);
  });
  it('STOCK: refuses a total the recipe table would change when it rounds to 2 decimals', () => {
    const totalOnly = { ...row, driver: 'qty' as const, recipe_total_only: true };
    expect(recipeItemDefect({ ...totalOnly, quantity: '0.0469' }, 'liquid', undefined, '80')).toMatch(/would change 0\.0469 Gal to 0\.05/);
    expect(recipeItemDefect({ ...totalOnly, quantity: '20.125' }, 'liquid', undefined, '80')).toMatch(/2 decimals/);
    expect(recipeItemDefect({ ...totalOnly, quantity: '20.12' }, 'liquid', undefined, '80')).toBeNull();
    // With a rate the next job works the total out again, so only a real change is refused.
    expect(recipeItemDefect({ ...row, quantity: '20.3125' }, 'liquid', undefined, '80')).toBeNull();
    expect(recipeItemDefect({ ...row, quantity: '0.0469' }, 'liquid', undefined, '80')).toMatch(/2 decimals/);
    expect(recipeItemDefect({ ...row, quantity: '0.004' }, 'liquid', undefined, '80')).toMatch(/to 0\b/);
  });
});

describe('chemRowsToRecipeItems', () => {
  it('keeps only product-bearing rows', () => {
    const rows: RecipeItemSource[] = [
      { product_id: PROD_ID, product_name: 'A', quantity: '1', unit: 'gal', rate_per_acre: '1', price_per_unit_cents: '100' },
      { product_id: '', product_name: '', quantity: '0', unit: '', rate_per_acre: '', price_per_unit_cents: '0' },
    ];
    expect(chemRowsToRecipeItems(rows)).toHaveLength(1);
  });
});

describe('round-trip: save chem rows -> recipe items -> load back', () => {
  it('products/rates/units/price match what was saved', () => {
    const rows: RecipeItemSource[] = [
      { product_id: PROD_ID, product_name: 'Roundup', quantity: '50', unit: 'gal', rate_per_acre: '2', price_per_unit_cents: '800' },
    ];
    // Save direction
    const items = chemRowsToRecipeItems(rows);
    expect(items[0].quantity).toBe(50);
    expect(items[0].rate_per_acre).toBe(2);
    expect(items[0].price_per_unit_cents).toBe(800);

    // Persisted recipe item (what the DB would hand back)
    const persisted = recipeItem({
      product_id: items[0].product_id,
      product_name: items[0].product_name,
      quantity: items[0].quantity,
      unit: items[0].unit,
      rate_per_acre: items[0].rate_per_acre,
      price_per_unit_cents: items[0].price_per_unit_cents,
    });

    // Load direction
    const seed = recipeItemToChemRowSeed(persisted, product(), 1);
    expect(seed.product_id).toBe(rows[0].product_id);
    expect(seed.quantity).toBe(rows[0].quantity);
    expect(seed.unit).toBe(rows[0].unit);
    expect(seed.rate_per_acre).toBe(rows[0].rate_per_acre);
    expect(seed.price_per_unit_cents).toBe(rows[0].price_per_unit_cents);
  });
});

describe('last-used recipe (localStorage shortcut)', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips a stored id', () => {
    expect(getLastRecipeId()).toBeNull();
    setLastRecipeId('rec-123');
    expect(getLastRecipeId()).toBe('rec-123');
  });
});
