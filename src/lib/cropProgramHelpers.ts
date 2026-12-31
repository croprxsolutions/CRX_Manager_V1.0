/**
 * cropProgramHelpers — pure, framework-free helpers for loading a saved Crop
 * Program's products into the JobDetail Chemicals editor (Structure Wave-2 P2-4).
 *
 * Crop programs are reusable product/rate templates stored as JSON in
 * `app_settings` (setting_key='crop_programs') by src/pages/CropPrograms.tsx.
 * They were write-only — nothing consumed them. This wires an "Apply Program"
 * flow that drops a program's products into the in-memory chem rows so the user
 * reviews/edits and Saves like any other chemical edit.
 *
 * Same non-destructive philosophy as recipeHelpers (NOT the server-side
 * load_recipe_into_job RPC, which DELETEs all job_chemicals): loading APPENDS to
 * the editable grid, never wipes existing lines, and works on an unsaved job.
 *
 * These are pure so the program→chem-row mapping is unit-tested without the page.
 */

import type { Product } from '../types';
import type { RecipeChemRowSeed } from './recipeHelpers';
import { productStockUnit } from './chemCalculator';
import { getStatedTierPriceCents } from './quoteCalc';

/** One product line inside a crop program. Mirrors the shape written by
 *  src/pages/CropPrograms.tsx (kept in sync — the store has no DB table). */
export interface ProgramItem {
  product_id: string;
  product_name: string;
  rate: number;
  rate_unit: string;
  section_name: string;
  notes: string;
}

/** A reusable crop program template (app_settings JSON, key='crop_programs'). */
export interface CropProgram {
  id: string;
  name: string;
  description: string;
  crop_type: string;
  season: string;
  is_active: boolean;
  items: ProgramItem[];
  created_at: string;
  updated_at: string;
}

const isRate = (n: number | null | undefined): n is number => Number.isFinite(n) && (n as number) > 0;

/**
 * The rate a program row keeps after its product is picked (#3537, same rule as quote lines):
 * re-picking the same product keeps the typed rate; a different product never inherits it and
 * takes its own default rate in its catalog unit, or a blank rate (0) the admin must fill in.
 * A row with no product yet keeps a typed rate when the product has no default. A kept rate
 * keeps its own unit (blank until the admin picks one): the number means nothing in another unit.
 */
export function pickedProgramRate(
  item: Pick<ProgramItem, 'product_id' | 'rate' | 'rate_unit'>,
  product: Pick<Product, 'id' | 'rate_per_acre' | 'rate_unit' | 'inventory_unit' | 'product_form'>,
): Pick<ProgramItem, 'rate' | 'rate_unit'> {
  const catalogUnit = (product.product_form === 'seed' || product.product_form === 'each'
    ? product.inventory_unit : product.rate_unit) || '';
  const hasDefault = isRate(product.rate_per_acre);
  const keep = isRate(item.rate) && (item.product_id === product.id || (!item.product_id && !hasDefault));
  if (keep) return { rate: item.rate, rate_unit: item.rate_unit };
  return { rate: hasDefault ? product.rate_per_acre as number : 0, rate_unit: catalogUnit };
}

/** The first row with a product but no usable rate or unit, or -1; Save refuses while one exists (#3537). */
export function firstItemMissingRate(items: Pick<ProgramItem, 'product_id' | 'rate' | 'rate_unit'>[]): number {
  return items.findIndex((i) => i.product_id && !(isRate(i.rate) && i.rate_unit));
}

/** Parse the raw app_settings.setting_value JSON into a program list (never throws). */
export function parseCropPrograms(settingValue: string | null | undefined): CropProgram[] {
  if (!settingValue) return [];
  try {
    const parsed = JSON.parse(settingValue);
    return Array.isArray(parsed) ? (parsed as CropProgram[]) : [];
  } catch {
    return [];
  }
}

/**
 * Active programs ordered for a job: programs whose crop_type matches ANY of the
 * job's field crops come first (case-insensitive), then alphabetical. Inactive
 * programs are dropped. Non-destructive on the input (returns a new array).
 */
export function orderProgramsForJob(programs: CropProgram[], jobCrops: string[]): CropProgram[] {
  const crops = new Set(jobCrops.map((c) => (c || '').trim().toLowerCase()).filter(Boolean));
  return programs
    .filter((p) => p.is_active)
    .slice()
    .sort((a, b) => {
      const am = crops.has((a.crop_type || '').trim().toLowerCase()) ? 0 : 1;
      const bm = crops.has((b.crop_type || '').trim().toLowerCase()) ? 0 : 1;
      if (am !== bm) return am - bm;
      return (a.name || '').localeCompare(b.name || '');
    });
}

/**
 * Map a crop-program item (+ its current product, + the customer's tier) into a
 * chem-row seed for the job editor. The program's per-acre rate + unit are
 * authoritative (the program author set them); cost/vendor/REI/PHI come from the
 * live product. Programs carry no price, so fall back to the customer's tier price
 * (never a silent $0). Quantity starts at 0 and is re-derived from rate × acres by
 * the caller (recomputeChemRowForAcres) once the job's fields/acreage are known.
 */
export function programItemToChemRowSeed(
  item: ProgramItem,
  product: Product | undefined,
  tier: 1 | 2 | 3,
): RecipeChemRowSeed {
  // A missing tier-2/3 price falls back to tier 1 (never a silent $0); a stated $0 is kept. Null when
  // the product states no price: the line's price is then left blank so the job's save check asks
  // for one instead of billing it at $0.
  const tierPriceCents = product ? getStatedTierPriceCents(product, tier) : null;
  const costStockCents = product?.current_cost != null ? Math.round(product.current_cost * 100) : 0;
  const rate = typeof item.rate === 'number' && Number.isFinite(item.rate) ? item.rate : null;
  const writtenUnit = (item.rate_unit || '').trim() || product?.rate_unit || '';
  // On a dry product "Dry oz" and "oz" are one measure, and label maximums are kept in "oz": one spelling
  // keeps the over-label check working. On any other form it stays, so it is refused, not read as fluid.
  const rateUnit = product?.product_form === 'dry' ? writtenUnit.replace(/^dry\s+(?=oz|ounce)/i, '') : writtenUnit;

  return {
    product_id: item.product_id,
    product_name: item.product_name || product?.product_name || '',
    quantity: '0',
    // The stock unit, at the exact catalog price; the caller converts the rate into it.
    unit: productStockUnit(product),
    rate_per_acre: rate != null ? rate.toString() : '',
    rate_unit: rateUnit,
    cost_per_unit_cents: costStockCents.toString(),
    price_per_unit_cents: tierPriceCents?.toString() ?? '',
    ...(tierPriceCents != null ? { price_from_catalog: true as const } : {}),
    diluent_rate: '',
    rei_hours: product?.rei_hours != null ? product.rei_hours.toString() : '',
    phi_days: product?.phi_days != null ? product.phi_days.toString() : '',
    warehouse: '',
    vendor: product?.vendor || '',
    driver: 'rate',
  };
}
