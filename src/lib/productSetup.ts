import type { Product, ProductCategory } from '../types';
import { checkMutationResult, supabaseUntyped } from './db';
import { EPA_REGISTRATION_PATTERN } from './productBrands';
import { calculateSimilarity } from './productIdentityResolver';
import { PRODUCT_RATE_KEYS } from './productRateLock';

const PRODUCT_DETAIL_FIELDS = [
  'product_name', 'sku', 'category', 'vendor', 'manufacturer',
  'container_size', 'unit_size', 'suggested_rate', 'rate_per_acre', 'rate_unit',
  'notes', 'epa_registration', 'product_form', 'inventory_unit',
  'container_unit', 'container_type', 'is_rup', 'signal_word', 'internal_notes',
  'quoting_notes', 'rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable',
  'max_label_rate', 'max_label_rate_unit', 'use_timings', 'msrp_cents',
] as const satisfies ReadonlyArray<keyof Product>;

type ProductDetailField = (typeof PRODUCT_DETAIL_FIELDS)[number];

const PRODUCT_PARENT_OWNED_DETAIL_FIELDS = new Set<ProductDetailField>([
  'category', 'use_timings', 'epa_registration',
]);

/** Only the normalized, non-pricing detail fields that changed since this page loaded. */
export function normalizedProductSetupDiff(
  draft: Partial<Product>, loaded: Product, parentOwned = false,
): Partial<Product> {
  const diff: Partial<Product> = {};
  for (const field of PRODUCT_DETAIL_FIELDS) {
    if (PRODUCT_RATE_KEYS.includes(field as (typeof PRODUCT_RATE_KEYS)[number])
      || (parentOwned && PRODUCT_PARENT_OWNED_DETAIL_FIELDS.has(field))
      || !(field in draft)) continue;

    if (field === 'use_timings') {
      const current = new Set(draft.use_timings ?? []);
      const previous = new Set(loaded.use_timings ?? []);
      if (current.size !== previous.size || [...current].some((timing) => !previous.has(timing))) {
        Object.assign(diff, { use_timings: [...(draft.use_timings ?? [])] });
      }
      continue;
    }

    const current = draft[field];
    const previous = loaded[field];
    // Inputs write '' where the row holds null; both mean "blank" for every detail field.
    const same = (current === '' || current == null ? null : current) === (previous === '' || previous == null ? null : previous);
    if (!same) Object.assign(diff, { [field]: current });
  }
  return diff;
}

/** The EPA spelling rule clear_product_interval_not_applicable() uses: no whitespace, upper case, blank = none. */
export function epaRegistrationKey(value: string | null | undefined): string | null {
  return (value ?? '').replace(/\s/g, '').toUpperCase() || null;
}

/** Only the normalized non-pricing detail fields changed since this page loaded. */
export function nonpricingProductPayload(product: Partial<Product>, persisted: Product, parentOwned = false): Record<string, unknown> {
  const diff = normalizedProductSetupDiff(product, persisted, parentOwned);
  if (Object.keys(diff).length === 0) return {};
  const payload: Record<string, unknown> = { ...diff };
  // A new EPA number clears the ticks in the database (a new label needs a fresh review), so none ride along.
  if ('epa_registration' in diff && epaRegistrationKey(diff.epa_registration) !== epaRegistrationKey(persisted.epa_registration)) {
    delete payload.rei_not_applicable;
    delete payload.phi_not_applicable;
  }
  return { ...payload, updated_at: new Date().toISOString() };
}

export async function listProductCategories(): Promise<ProductCategory[]> {
  const { data, error } = await supabaseUntyped
    .from('product_categories')
    .select('name, is_active, sort_order')
    .order('sort_order')
    .order('name');
  if (error) throw error;
  return (data ?? []) as ProductCategory[];
}

export function visibleProductCategories(categories: readonly ProductCategory[], current: string | null | undefined): ProductCategory[] {
  return categories.filter((category) => category.is_active || category.name === current);
}

function fieldChanged<T>(current: T, previous: T | undefined, hasSavedProduct: boolean): boolean {
  return !hasSavedProduct || current !== previous;
}

function intervalError(value: string, label: string, previous: number | null | undefined, hasSavedProduct: boolean): string | null {
  if (hasSavedProduct && value === (previous == null ? '' : String(previous))) return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (/^\d+$/.test(trimmed) && Number.isInteger(Number(trimmed)) && Number(trimmed) <= 2147483647) return null;
  return `${label} must be a whole number of zero or greater.`;
}

function keepUnchanged<T>(current: T, previous: T, normalized: T): T {
  return current === previous ? previous : normalized;
}

function keepUnchangedInterval(draft: string, previous: number | null, normalized: number | null | undefined): number | null | undefined {
  return draft === (previous == null ? '' : String(previous)) ? previous : normalized;
}

export function productSetupValidationMessage(
  product: Partial<Product>, reiDraft: string, phiDraft: string, persisted?: Product | null,
): string | null {
  if (fieldChanged(product.product_name, persisted?.product_name, Boolean(persisted)) && !product.product_name?.trim()) return 'Enter a product name.';
  if (fieldChanged(product.rate_per_acre, persisted?.rate_per_acre, Boolean(persisted))
    && product.rate_per_acre != null && (!Number.isFinite(product.rate_per_acre) || product.rate_per_acre < 0)) {
    return 'Rate Per Acre must be zero or greater.';
  }
  const reiError = intervalError(reiDraft, 'REI (hours)', persisted?.rei_hours, Boolean(persisted));
  if (reiError) return reiError;
  const phiError = intervalError(phiDraft, 'PHI (days)', persisted?.phi_days, Boolean(persisted));
  if (phiError) return phiError;
  const epa = product.epa_registration?.trim();
  if (fieldChanged(product.epa_registration, persisted?.epa_registration, Boolean(persisted)) && epa && !EPA_REGISTRATION_PATTERN.test(epa)) {
    return 'Enter an EPA number in a format like 524-475 or 100-1234-5905. This checks format only, not registration validity.';
  }
  return null;
}

export function normalizedProductSetup(
  product: Partial<Product>, reiDraft: string, phiDraft: string, persisted?: Product | null,
): Partial<Product> {
  const normalized: Partial<Product> = {
    ...product,
    product_name: product.product_name?.trim() ?? '',
    category: product.category?.trim() || null,
    sku: product.sku?.trim() || null,
    epa_registration: product.epa_registration?.trim() || null,
    vendor: product.vendor?.trim() || null,
    manufacturer: product.manufacturer?.trim() || null,
    rei_hours: reiDraft.trim() === '' ? null : Number(reiDraft),
    phi_days: phiDraft.trim() === '' ? null : Number(phiDraft),
  };
  if (!persisted) return normalized;
  return {
    ...normalized,
    product_name: keepUnchanged(product.product_name, persisted.product_name, normalized.product_name),
    category: keepUnchanged(product.category, persisted.category, normalized.category),
    sku: keepUnchanged(product.sku, persisted.sku, normalized.sku),
    epa_registration: keepUnchanged(product.epa_registration, persisted.epa_registration, normalized.epa_registration),
    vendor: keepUnchanged(product.vendor, persisted.vendor, normalized.vendor),
    manufacturer: keepUnchanged(product.manufacturer, persisted.manufacturer, normalized.manufacturer),
    rei_hours: keepUnchangedInterval(reiDraft, persisted.rei_hours, normalized.rei_hours),
    phi_days: keepUnchangedInterval(phiDraft, persisted.phi_days, normalized.phi_days),
  };
}

/**
 * WP-PM-6b basic Duplicate: the only fields a copy starts with. Everything else starts blank: SKU and
 * size (they belong to one package), prices and cost (set through the reviewed pricing change), and
 * every label and chemistry value (EPA number, RUP, signal word, intervals, rates, timings), which
 * must be entered for the new product rather than inherited unchecked.
 */
const DUPLICATE_COPIED_FIELDS = [
  'category', 'vendor', 'manufacturer', 'product_form', 'inventory_unit',
] as const satisfies ReadonlyArray<keyof Product>;

export type DuplicateProductSource = Pick<Product, 'id' | 'product_name' | (typeof DUPLICATE_COPIED_FIELDS)[number]>;

export function duplicateProductSource(product: Product): DuplicateProductSource {
  return {
    id: product.id,
    product_name: product.product_name,
    ...Object.fromEntries(DUPLICATE_COPIED_FIELDS.map((field) => [field, product[field]])),
  } as DuplicateProductSource;
}

/** The new product's starting draft for a copy of `source`; a blank source field keeps the form's default. */
export function duplicateProductDraft(source: DuplicateProductSource): Partial<Product> {
  return {
    product_name: `${source.product_name} (copy)`,
    ...Object.fromEntries(DUPLICATE_COPIED_FIELDS.flatMap((field) => (source[field] == null ? [] : [[field, source[field]]]))),
  };
}

export type ProductSetupFields = Pick<Product,
  'category' | 'product_form' | 'inventory_unit' | 'container_size' | 'container_unit'
  | 'epa_registration' | 'signal_word' | 'rei_hours' | 'phi_days' | 'rei_not_applicable' | 'phi_not_applicable'>;

const PESTICIDE_CATEGORIES = new Set(['Herbicide', 'Fungicide', 'Insecticide']);

// A product with an EPA number, or in a pesticide category, is treated as a registered pesticide.
// Everything else (fertilizer, adjuvant, seed, biological without an EPA number) needs only the base fields.
function isRegisteredPesticide(product: Partial<Pick<Product, 'category' | 'epa_registration'>>): boolean {
  return Boolean(product.epa_registration?.trim()) || PESTICIDE_CATEGORIES.has(product.category?.trim() ?? '');
}

/**
 * Setup fields still blank. A blank REI/PHI is unknown unless marked not applicable; a saved 0 is a real 0 and counts as set. RUP is a yes/no that always has a value.
 * `groupHasEpa`: a generic keeps its EPA numbers on its group (see `epaCoveredProductIds`), so its own blank number is not missing.
 */
export function missingProductSetup(product: Partial<ProductSetupFields>, groupHasEpa = false): string[] {
  const missing: string[] = [];
  if (!product.category?.trim()) missing.push('Category');
  if (!product.product_form) missing.push('Form');
  if (!product.inventory_unit?.trim()) missing.push('Inventory unit');
  if (product.container_size == null || !(product.container_size > 0)) missing.push('Container size');
  if (!product.container_unit?.trim()) missing.push('Container unit');
  // An EPA number on the group makes it a registered pesticide too, so its label fields still count.
  if (groupHasEpa || isRegisteredPesticide(product)) missing.push(...missingLabelFields(product, groupHasEpa));
  return missing;
}

function missingLabelFields(product: Partial<ProductSetupFields>, groupHasEpa: boolean): string[] {
  const missing: string[] = [];
  if (!product.epa_registration?.trim() && !groupHasEpa) missing.push('EPA number');
  if (!product.signal_word) missing.push('Signal word');
  if (product.rei_hours == null && !product.rei_not_applicable) missing.push('REI');
  if (product.phi_days == null && !product.phi_not_applicable) missing.push('PHI');
  return missing;
}

/** Existing names a typed vendor or manufacturer is probably a misspelling of; empty when it matches one exactly. */
export function nearMatchNames(value: string | null | undefined, existing: readonly string[]): string[] {
  const typed = value?.trim().toLowerCase();
  if (!typed || typed.length < 3) return [];
  if (existing.some((name) => name.trim() === value?.trim())) return [];
  return existing
    .map((name) => {
      const known = name.trim().toLowerCase();
      // A fragment of a longer name is mid-typing (the dropdown already lists those), not a misspelling.
      if (known !== typed && (known.includes(typed) || typed.includes(known))) return { name, score: 0 };
      return { name, score: calculateSimilarity(typed, known) };
    })
    .filter(({ score }) => score >= 0.75)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, 3)
    .map(({ name }) => name);
}

export type SetupFilter = '' | 'incomplete';

export function isSetupIncomplete(product: Partial<ProductSetupFields> & { id?: string }, epaCovered?: ReadonlySet<string>): boolean {
  return missingProductSetup(product, Boolean(product.id && epaCovered?.has(product.id))).length > 0;
}

/**
 * Products whose group carries an EPA number, in the same four places fetchParentEpaNumbers reads: the parent's
 * generic number, any size's own number, an active parent brand, or a legacy brand. Ungrouped products count their own legacy brands.
 */
export function epaCoveredProductIds(
  parents: ReadonlyArray<{ id: string; generic_epa_registration: string | null; sizes: ReadonlyArray<{ product_id: string }> }>,
  products: ReadonlyArray<{ id: string; epa_registration?: string | null }>,
  numberedParentIds: ReadonlySet<string>,
  numberedProductIds: ReadonlySet<string>,
): Set<string> {
  const covered = new Set(numberedProductIds);
  for (const product of products) if (product.epa_registration?.trim()) covered.add(product.id);
  const numbered = new Set(covered);
  for (const parent of parents) {
    const ids = parent.sizes.map((size) => size.product_id);
    if (parent.generic_epa_registration?.trim() || numberedParentIds.has(parent.id) || ids.some((id) => numbered.has(id))) {
      for (const id of ids) covered.add(id);
    }
  }
  return covered;
}

export type IntervalFilterable<Q> = { is(column: string, value: null): Q; eq(column: string, value: unknown): Q };

type ProductSetupFilterable<Q> = IntervalFilterable<Q> & {
  contains(column: string, value: unknown): Q;
  containedBy(column: string, value: unknown): Q;
};

const PRODUCT_DETAIL_IDENTITY_FIELDS = [
  'product_name', 'sku', 'manufacturer', 'category', 'vendor', 'container_type', 'unit_size',
  'product_form', 'inventory_unit', 'container_unit', 'signal_word', 'is_rup', 'msrp_cents',
] as const satisfies ReadonlyArray<keyof Product>;

function matchReadValue<Q extends IntervalFilterable<Q>>(query: Q, field: string, value: unknown): Q {
  return value == null ? query.is(field, null) : query.eq(field, value);
}

// REI/PHI do not move pricing_version, so an edited pair saves only over the pair this page read.
export function matchReadIntervals<Q extends IntervalFilterable<Q>>(query: Q, payload: object, read: Product): Q {
  let filtered = query;
  for (const [interval, flag] of [['rei_hours', 'rei_not_applicable'], ['phi_days', 'phi_not_applicable']] as const) {
    if (!(interval in payload) && !(flag in payload)) continue;
    const readValue = read[interval];
    filtered = readValue == null ? filtered.is(interval, null) : filtered.eq(interval, readValue);
    filtered = filtered.eq(flag, read[flag] ?? false);
  }
  return filtered;
}

/** Add the loaded-value guards for short identity and label fields sent by Product Detail. */
export function matchReadProductSetup<Q extends ProductSetupFilterable<Q>>(
  query: Q, payload: object, read: Product,
): Q {
  let filtered = query;
  for (const field of PRODUCT_DETAIL_IDENTITY_FIELDS) {
    if (field in payload) filtered = matchReadValue(filtered, field, read[field]);
  }
  // MSRP is per inventory unit, so it saves only over the unit this page showed.
  if ('msrp_cents' in payload && !('inventory_unit' in payload)) {
    filtered = matchReadValue(filtered, 'inventory_unit', read.inventory_unit);
  }
  if ('use_timings' in payload) {
    const timings = read.use_timings ?? [];
    filtered = filtered.contains('use_timings', timings).containedBy('use_timings', timings);
  }

  filtered = matchReadIntervals(filtered, payload, read);
  // These fields describe the same label. Match its loaded EPA number once, even for an EPA-only edit.
  if (['epa_registration', 'signal_word', 'is_rup', 'rei_hours', 'rei_not_applicable', 'phi_days', 'phi_not_applicable']
    .some((field) => field in payload)) {
    filtered = matchReadValue(filtered, 'epa_registration', read.epa_registration);
  }
  return filtered;
}

export async function updateNonpricingProductDetails(
  payload: Record<string, unknown>, persisted: Product, client: typeof supabaseUntyped = supabaseUntyped,
): Promise<boolean> {
  if (Object.keys(payload).length === 0) return false;
  const query = client
    .from('products')
    .update(payload)
    .eq('id', persisted.id)
    .eq('pricing_version', persisted.pricing_version);
  const result = await matchReadProductSetup(query, payload, persisted).select('id');
  if (!result.error && Array.isArray(result.data) && result.data.length === 0) {
    throw new Error('Product details changed after this page loaded. Reload before saving.');
  }
  checkMutationResult(result, 'Update product details');
  return true;
}
