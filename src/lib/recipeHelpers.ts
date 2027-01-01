/**
 * recipeHelpers — pure, framework-free helpers for loading/saving blend recipes
 * from the JobDetail Chemicals/Charges tab (field-app parity #2).
 *
 * Why client-side load (not the destructive load_recipe_into_job RPC):
 *   The server RPC DELETEs ALL job_chemicals first, requires the job to be saved,
 *   and forces a refetch — so it wipes unsaved edits and can't run on a brand-new
 *   job. The ChemMan flow is "drop these products into the editor, keep editing,
 *   then Save". Mapping a recipe into the in-memory chem rows keeps every line
 *   editable, lets the user choose REPLACE or ADD, never touches unrelated job
 *   data, and works on a new (unsaved) job. The job is persisted on the next Save
 *   like any other chemical edit.
 *
 * These functions are pure so the round-trip (save a recipe → load it back →
 * products/rates/units match) is unit-tested without mounting the page.
 */

import { invoiceRoundingDefect, stockUnitDefect } from './stockUnitDefect';
import type { BlendRecipeItem, Product, ProductForm } from '../types';
import { catalogPriceText } from './customerReprice';
import { chemLineEntryDefect, zeroAmountDefect, chemUnitSizes, productStockUnit, unitHasCharacterSaveJobRefuses } from './chemCalculator';
import { isExactDecimalText, quantityTimesDollarsCents } from './money';

/** localStorage key for the per-browser "last used recipe" shortcut. */
const LAST_RECIPE_KEY = 'crx-last-recipe-id';

/** The fields a recipe load needs to produce a JobDetail ChemRow. ChemRow is a
 *  superset of this shape, so the page spreads the result onto a fresh row. */
export interface RecipeChemRowSeed {
  product_id: string;
  product_name: string;
  quantity: string;
  unit: string;
  rate_per_acre: string;
  rate_unit: string;
  cost_per_unit_cents: string;
  price_per_unit_cents: string;
  /** Set when the price came from the catalog, so a customer change may replace it. */
  price_from_catalog?: true;
  diluent_rate: string;
  rei_hours: string;
  phi_days: string;
  warehouse: string;
  vendor: string;
  /** The side the recipe states: a later acreage change re-derives the other one. */
  driver: 'rate' | 'qty';
}

/** The minimal chem-row shape needed to build a save_blend_recipe p_items entry. */
export interface RecipeItemSource {
  product_id: string;
  product_name: string;
  quantity: string;
  unit: string;
  rate_per_acre: string;
  price_per_unit_cents: string;
  /** Save the total alone, so another job uses that total whatever its acres. */
  recipe_total_only?: boolean;
}

/** One p_items element for the save_blend_recipe RPC. */
export interface RecipeItemPayload {
  product_id: string;
  product_name: string;
  quantity: number;
  unit: string;
  rate_per_acre: number | null;
  price_per_unit_cents: number;
  notes: string | null;
}

/**
 * The unit a fixed total's rate is worked out in. A seed or each product is only ever rated in its stock unit;
 * a total in some other unit keeps the usual one, because the stock unit could not be worked out from it.
 */
function workedOutRateUnit(unit: string, product: Product | undefined): string {
  const stockUnit = productStockUnit(product);
  const ratedInStockUnit = (product?.product_form === 'seed' || product?.product_form === 'each')
    && chemUnitSizes(stockUnit, unit, product.product_form) != null;
  return ratedInStockUnit ? stockUnit : product?.rate_unit || '';
}

/**
 * Map a saved recipe item (+ its current product, + the customer's tier) into a
 * chem-row seed for the job editor.
 *
 * Pricing intent ("preserve sensible pricing"): a recipe price OVERRIDES the tier
 * default when set; otherwise fall back to the customer's tier price so a loaded
 * line is never silently $0 (the old server RPC hard-set price 0). Cost, vendor,
 * REI/PHI come from the live product; rate/qty/unit come from the recipe.
 */
export function recipeItemToChemRowSeed(
  item: BlendRecipeItem,
  product: Product | undefined,
  tier: 1 | 2 | 3,
): RecipeChemRowSeed {
  const recipePrice = item.price_per_unit_cents ?? 0;
  // Blank when neither the recipe nor the product states a price: the job's save check then asks
  // for one instead of billing the line at $0. A missing tier-2/3 price falls back to tier 1; a
  // stated $0 is kept.
  // The recipe's own unit, blank included: inventing one would re-label its number.
  const unit = item.unit || '';
  const stockUnit = productStockUnit(product);
  // The catalog price is per the product's stock unit, so it is put in the line's unit (blank when
  // it cannot be).
  let price = recipePrice > 0 ? recipePrice.toString() : '';
  if (recipePrice <= 0 && product) {
    price = catalogPriceText(product, unit, tier);
  }

  // The catalog cost is per stock unit; the line's is per the recipe's unit. Blank when it cannot be
  // carried over, so the save asks an admin for it.
  const costSizes = chemUnitSizes(unit, stockUnit, product?.product_form);
  let cost = '0';
  if (product?.current_cost != null) {
    cost = costSizes ? quantityTimesDollarsCents(costSizes.from / costSizes.to, product.current_cost).toString() : '';
  }
  // A recipe stores its rate WITHOUT the rate's unit, and the product's usual unit may not be the one
  // it was written in, so a rate loads with its unit blank and the save asks for it. A recipe with
  // only a total has nothing to misread: its rate is worked out from the total, in the usual unit, or
  // the stock unit when the product is rated in no other.
  const hasRate = item.rate_per_acre != null;

  return {
    product_id: item.product_id,
    product_name: item.product_name || product?.product_name || '',
    quantity: item.quantity != null ? item.quantity.toString() : '0',
    unit,
    rate_per_acre: item.rate_per_acre != null ? item.rate_per_acre.toString() : '',
    rate_unit: hasRate ? '' : workedOutRateUnit(unit, product),
    cost_per_unit_cents: cost,
    price_per_unit_cents: price,
    ...(recipePrice <= 0 && price !== '' ? { price_from_catalog: true as const } : {}),
    diluent_rate: '',
    rei_hours: product?.rei_hours != null ? product.rei_hours.toString() : '',
    phi_days: product?.phi_days != null ? product.phi_days.toString() : '',
    warehouse: '',
    vendor: product?.vendor || '',
    driver: hasRate ? 'rate' : 'qty',
  };
}

/** A line set by its total also shows the rate it works out to, so only the user can say which is meant. */
export function needsTotalChoice(row: { product_id: string; rate_per_acre: string; driver?: 'rate' | 'qty' }): boolean {
  return Boolean(row.product_id) && row.driver === 'qty' && row.rate_per_acre.trim() !== '';
}

/** The rate a recipe stores for this line: none when the line is kept as a fixed total. */
function recipeRateText(row: RecipeItemSource): string {
  return row.recipe_total_only ? '' : row.rate_per_acre.trim();
}

/**
 * Map a job chem row into a save_blend_recipe p_items entry (the reverse of the
 * load). Only rows with a product are recipe-worthy. Numbers are parsed from the
 * string-backed grid; price is carried so the round-trip preserves it.
 */
export function chemRowToRecipeItem(row: RecipeItemSource): RecipeItemPayload | null {
  if (!row.product_id) return null;
  return {
    product_id: row.product_id,
    product_name: row.product_name || '',
    quantity: parseFloat(row.quantity) || 0,
    unit: row.unit,
    rate_per_acre: recipeRateText(row) !== '' ? parseFloat(recipeRateText(row)) : null,
    price_per_unit_cents: parseInt(row.price_per_unit_cents, 10) || 0,
    notes: null,
  };
}

/**
 * save_blend_recipe refuses a line with no quantity and stores 2 decimals of it. A total-only recipe is
 * reused as that total, so it must fit exactly. With a rate the job works the total out again and only a
 * blend ticket shows the stored one, so ordinary rounding is allowed and a real change is not.
 */
function recipeAmountDefect(rate: string, quantity: number, unit: string): string | null {
  if (!(quantity > 0)) return 'its Total Applied is blank or 0';
  if (rate !== '' && Number(rate) === 0) return 'its rate is 0. Type the rate, or clear it to keep only the total';
  // Shifted as decimal text, so a half rounds up as PostgreSQL rounds it (0.045 to 0.05).
  const stored = Number(`${Math.round(Number(`${quantity}e2`))}e-2`);
  const allowed = rate === '' ? 1e-9 : quantity * 0.005;
  return Math.abs(stored - quantity) > allowed
    ? `a recipe keeps totals to 2 decimals, which would change ${quantity} ${unit} to ${stored}. Use a smaller Unit`
    : null;
}

function recipeUnitDefect(row: { unit: string; rate_unit: string }): string | null {
  if (!row.unit.trim()) return 'its Unit is blank';
  // Save Job refuses these on a priced line, and the next job made from the recipe would inherit them.
  return [row.unit, row.rate_unit].some(unitHasCharacterSaveJobRefuses)
    ? 'its Unit or Rate Unit has a character this system cannot read. Pick both again' : null;
}

/**
 * Why a job line cannot be saved into a recipe, or null. A recipe is reused on other jobs, so it never
 * stores a number the job itself could not save, or one whose unit is unknown.
 */
export function recipeItemDefect(
  row: RecipeItemSource & { rate_unit: string; driver?: 'rate' | 'qty'; customer_supplied?: boolean },
  form: ProductForm | null,
  product?: { inventory_unit?: string | null },
  acres?: string | null,
): string | null {
  if (!row.product_id) return null;
  const unitDefect = recipeUnitDefect(row);
  if (unitDefect) return unitDefect;
  const amounts = [['rate', row.rate_per_acre], ['quantity', row.quantity]] as const;
  const bad = amounts.find(([, text]) => text.trim() !== '' && !(isExactDecimalText(text) && Number(text) >= 0));
  if (bad) return `its ${bad[0]} is not a plain number`;
  const price = row.price_per_unit_cents.trim();
  // The recipe would store a blank price as 0, which loads as the catalog price. The job refuses it too.
  if (price === '' && !row.customer_supplied) return 'its price is blank';
  if (price !== '' && !(/^\d+(\.0*)?$/.test(price) && Number.isSafeInteger(Number(price)))) return 'its price is not a whole number of cents';
  if (row.rate_per_acre.trim() !== '') {
    if (!row.rate_unit.trim()) return 'its rate has no unit';
    if (!chemUnitSizes(row.rate_unit, row.unit, form)) return `its rate in ${row.rate_unit} cannot be converted to ${row.unit}`;
  }
  // The job's own rules, on the job's own acres.
  const defect = chemLineEntryDefect(row, acres ?? '0', form);
  if (defect) return defect;
  const billingDefect = zeroAmountDefect(price, row.quantity) ?? stockUnitDefect(row.unit, product, form)
    ?? (row.customer_supplied ? null : invoiceRoundingDefect(row, product?.inventory_unit, form));
  if (billingDefect) return billingDefect;
  return recipeAmountDefect(recipeRateText(row), Number(row.quantity), row.unit);
}

/** Build the full p_items array for save_blend_recipe, dropping product-less rows. */
export function chemRowsToRecipeItems(rows: RecipeItemSource[]): RecipeItemPayload[] {
  return rows
    .map(chemRowToRecipeItem)
    .filter((p): p is RecipeItemPayload => p !== null);
}

/** Persist the last recipe loaded into a job (per-browser shortcut). */
export function setLastRecipeId(id: string): void {
  try {
    localStorage.setItem(LAST_RECIPE_KEY, id);
  } catch {
    // ignore storage errors (private mode / quota)
  }
}

/** Read the last recipe loaded into a job, or null if none / unavailable. */
export function getLastRecipeId(): string | null {
  try {
    return localStorage.getItem(LAST_RECIPE_KEY);
  } catch {
    return null;
  }
}
