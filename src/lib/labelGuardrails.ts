/**
 * labelGuardrails — Beyond-parity §5 Label-Rate Guardrails (pure, framework-free, tested).
 *
 * At tank-mix build/edit time we compare each chemical line's per-acre rate to the
 * product's MAX LABEL RATE (§1: products.max_label_rate / max_label_rate_unit), surface
 * the REI (re-entry interval) and PHI (pre-harvest interval) windows, and warn when a
 * field's harvest date falls inside the PHI window.
 *
 * SAFETY POLICY — DEFAULT IS *WARN*, NEVER BLOCK.
 *   Mason has NOT authorized a hard block. The guardrail mode lives in app_settings
 *   ('label_rate_guardrail_mode', see labelGuardrailSetting.ts) and defaults to 'warn'.
 *   In 'warn' mode an over-label rate is FLAGGED but the mix still saves — the guardrail
 *   never prevents a save. 'block' is opt-in by the owner later, and even then an admin
 *   override with a LOGGED reason must let the save proceed (see needsOverride below).
 *
 * UNIT SAFETY (load-bearing): we compare numerically when the rate's unit and the max-label
 * unit match after normalization, or when both are per-acre units of one kind (weight or
 * volume), converted first (40 oz/acre vs 2 pt/acre is 40 vs 32). Weight is never compared
 * with volume, and a bare 'oz' takes its kind from the product's form. Anything else (another
 * denominator, an unknown unit, a missing unit) is 'cannot_compare' — NO over-rate flag
 * (graceful, no false positive). When the product has no max on file at all, the result is
 * 'no_label_max' — a soft informational note, never a block, never an error.
 *
 * This module is React-free so every branch is unit-tested in isolation
 * (labelGuardrails.test.ts).
 */

import { todayInBusinessTz } from './dateUtils';
import type { ProductForm } from '../types';

// ── Unit normalization (mirrors SQL normalize_rate_unit: unit_fold_invisible, then lower(btrim(unit))) ──

// Every character JS .trim() strips (bar U+FEFF, deleted below) becomes a space, as in the SQL fold, so SQL btrim
// and JS .trim() remove the same characters and an interior tab reads as a space on both sides (KI-16, 2026-11-10).
// Built from character codes: eslint's no-irregular-whitespace forbids writing them literally.
const TRIM_WHITESPACE_CODES = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x00a0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
];
const INVISIBLE_AS_SPACE = new RegExp(`[${TRIM_WHITESPACE_CODES.map((c) => String.fromCharCode(c)).join('')}]`, 'g');
const INVISIBLE_DELETED = new RegExp(
  `[${[0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff].map((c) => String.fromCharCode(c)).join('')}]`,
  'g',
);

/**
 * Mirror of the SQL `unit_fold_invisible` (migrations 20261231100000, 20270101000000): tabs, line breaks and
 * the Unicode spaces become a space; soft hyphen, zero-width characters, word joiner and BOM are deleted.
 * The SQL `normalize_rate_unit` applies it before trimming, so a pasted unit bills like a typed one.
 */
export function foldInvisibleUnitChars(text: string): string {
  return text.replace(INVISIBLE_AS_SPACE, ' ').replace(INVISIBLE_DELETED, '');
}

/**
 * Normalize a rate/max unit for comparison: trim, lowercase, strip a trailing per-acre
 * suffix ('/acre', '/ac', '/a', ' per acre'), and collapse the common synonyms so
 * 'oz/acre' and 'OZ' compare equal but 'oz' and 'pt' never do. Empty/blank → null.
 *
 * We deliberately ONLY canonicalize the bare measure token (oz/pt/qt/gal/lb/ton/...);
 * an unknown token is kept as-is (lowercased) so two identical unknown strings still
 * match, but a mismatch is never coerced into a match.
 */
/**
 * Dotted fluid-ounce spellings. `normalize_rate_unit` maps them to 'fl oz', NOT 'oz': billing then sizes them on a
 * liquid product and still refuses them on a dry one, where 'oz' would mean a weight ounce (KI-16, 20270101000000).
 */
export const DOTTED_FLUID_OUNCE: ReadonlySet<string> = new Set(['fl. oz', 'fl.oz', 'fl oz.', 'fl. oz.', 'fl.oz.', 'floz.']);

export function normalizeRateUnit(unit: string | null | undefined): string | null {
  const raw = foldInvisibleUnitChars(unit ?? '').trim().toLowerCase();
  if (raw === '') return null;
  // Drop ONLY a recognized per-acre denominator ('oz/acre' -> 'oz', 'pt/ac' -> 'pt',
  // 'gal per acre' -> 'gal'). A DIFFERENT denominator (e.g. 'L/ha', 'fl oz/100 gal') is
  // deliberately KEPT WHOLE so it never collapses to the same token as a per-acre rate —
  // it then won't match a per-acre max and compareToMaxRate returns 'cannot_compare'
  // instead of a false over/within flag. (Codex r3 P2.)
  let base = raw;
  const acreDenom = /\s*\/\s*(?:ac|acre|acres|a)\s*$/; // '/ac', '/acre', '/acres', '/a'
  if (acreDenom.test(base)) {
    base = base.replace(acreDenom, '').trim();
  } else if (/\s+per\s+acre$/.test(base)) {
    base = base.replace(/\s+per\s+acre$/, '').trim();
  } else if (base.includes('/')) {
    // A non-acre denominator present → keep the full string so it can't match a bare unit.
    return base;
  }
  if (base === '') return null;
  if (DOTTED_FLUID_OUNCE.has(base)) return 'fl oz';
  // Canonicalize common synonyms so equivalent spellings compare equal.
  const SYNONYMS: Record<string, string> = {
    oz: 'oz', ounce: 'oz', ounces: 'oz', 'fl oz': 'oz', floz: 'oz', 'fluid ounce': 'oz',
    pt: 'pt', pint: 'pt', pints: 'pt',
    qt: 'qt', quart: 'qt', quarts: 'qt',
    gal: 'gal', gallon: 'gal', gallons: 'gal', gl: 'gal',
    lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
    ton: 'ton', tons: 'ton',
    g: 'g', gram: 'g', grams: 'g',
    kg: 'kg', kilogram: 'kg', kilograms: 'kg',
    l: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l',
    ml: 'ml',
  };
  // Own-property lookup ONLY. A plain object literal inherits 'constructor', '__proto__',
  // 'toString', 'valueOf', etc; SYNONYMS['constructor'] returns the Object CONSTRUCTOR, which is
  // non-nullish so '??' does not fire and this function silently breaks its string return
  // contract. A product rate_unit is free text (the CSV import writes it unvalidated), so those
  // names are reachable. hasOwnProperty.call keeps the contract for every input.
  return Object.prototype.hasOwnProperty.call(SYNONYMS, base) ? SYNONYMS[base] : base;
}

// ── Unit kind and size, for comparing two different units ───────────────────

const MILLIGRAM_OZ = 1 / 28349.523125;

/**
 * Size per unit: fluid ounces for volume, weight ounces for weight. The same units and factors as the
 * server's product_rate_units (RT-1). Keys are normalizeRateUnit results; ounces are read separately
 * below, because that function folds 'fl oz' into 'oz'.
 */
const UNIT_SIZES: ReadonlyMap<string, SizedUnit> = new Map([
  ['pt', { kind: 'volume', size: 16 }],
  ['qt', { kind: 'volume', size: 32 }],
  ['gal', { kind: 'volume', size: 128 }],
  ['lb', { kind: 'weight', size: 16 }],
  ['g', { kind: 'weight', size: 1 / 28.349523125 }],
  ['mg', { kind: 'weight', size: MILLIGRAM_OZ }],
  // Spellings the billing code also sizes, which normalizeRateUnit leaves as they are.
  ['milligram', { kind: 'weight', size: MILLIGRAM_OZ }],
  ['milligrams', { kind: 'weight', size: MILLIGRAM_OZ }],
]);

interface SizedUnit {
  kind: 'volume' | 'weight';
  size: number;
}

/** One per-acre ending in every spelling the calculator and save_job read, 'fl oz-per-acre' included. */
const PER_ACRE = /\s*\/\s*(?:ac|acre|acres|a)$|[\s-]+per[\s-]+(?:acres|acre|ac|a)$/;

/** normalizeRateUnit, which mirrors the database and so leaves 'unit-per-acre' whole, for one spelling of per acre. */
function comparableUnit(unit: string | null | undefined): string | null {
  const text = foldInvisibleUnitChars(unit ?? '').trim().toLowerCase();
  return normalizeRateUnit(text.includes('/') ? text : text.replace(PER_ACRE, ''));
}

/**
 * The kind and size of a per-acre unit, or null when it cannot be converted. Ounces are told apart as the
 * server's _product_rate_max_unit does: a spelling that names its kind keeps it, and only a bare ounce
 * takes the product's form (fluid on a liquid, weight on a dry product, otherwise unknown).
 */
function sizedUnit(unit: string | null | undefined, form: ProductForm | null | undefined): SizedUnit | null {
  const base = foldInvisibleUnitChars(unit ?? '').trim().toLowerCase()
    .replace(PER_ACRE, '')
    .replace(/\s+/g, ' ');
  if (/^dry\.? ?(?:oz|ounces?)\.?$/.test(base)) return { kind: 'weight', size: 1 };
  if (/^(?:fl\.? ?oz\.?|fluid ?(?:oz|ounces?)\.?)$/.test(base)) return { kind: 'volume', size: 1 };
  if (/^(?:oz\.?|ounces?)$/.test(base)) {
    if (form === 'liquid') return { kind: 'volume', size: 1 };
    return form === 'dry' ? { kind: 'weight', size: 1 } : null;
  }
  return UNIT_SIZES.get(normalizeRateUnit(base) ?? '') ?? null;
}

// ── Rate-vs-max comparison ───────────────────────────────────────────────────

export type RateComparisonStatus =
  /** rate is at or below the label max (same unit, or converted) — OK. */
  | 'within'
  /** rate exceeds the label max (same unit, or converted) — over-label, FLAG. */
  | 'over'
  /** the product has no max_label_rate on file — soft note, never a block. */
  | 'no_label_max'
  /** rate present but the units do not convert / a unit is missing — can't compare, NO flag. */
  | 'cannot_compare'
  /** no rate entered yet on this line — nothing to compare. */
  | 'no_rate';

export interface RateComparison {
  status: RateComparisonStatus;
  /** The rate we compared (per-acre), echoed for display. */
  rate: number | null;
  /** The product's max label rate, echoed for display. */
  maxRate: number | null;
  /** The max's normalized unit when status is within/over (the rate may be in another unit); else null. */
  comparedUnit: string | null;
  /** The rate converted to the max's unit when status is within/over; else null. */
  rateInMaxUnit: number | null;
  /**
   * Set only by compareMixToMaxRates, when this line is under the max on its own but over it together with the
   * same product's other lines: their total, in the max's unit.
   */
  combinedRate: number | null;
}

/** Room for float rounding only, so a converted or added-up rate exactly at the maximum is not 'over'. */
const FLOAT_SLACK = 1 + 16 * Number.EPSILON;
const NOT_COMPARED = { comparedUnit: null, rateInMaxUnit: null, combinedRate: null };

/**
 * Compare a line's per-acre rate to a product's max label rate. Pure.
 *
 * Order of checks (each is a distinct, separately-tested branch):
 *  1. no rate entered            → 'no_rate'      (nothing to flag)
 *  2. no max on file (null/≤0)   → 'no_label_max' (soft note; NEVER a block/error)
 *  3. units missing or not convertible → 'cannot_compare' (graceful — no false over-rate)
 *  4. rate > max (converted if needed) → 'over'   (FLAG — over label)
 *  5. otherwise                  → 'within'       (OK)
 *
 * NaN/Infinity/negative inputs are treated defensively: a non-finite rate → 'no_rate',
 * a non-finite or non-positive max → 'no_label_max'. We never throw.
 *
 * @param productForm  tells a bare 'oz' apart (fluid or weight); without it a bare 'oz' is only
 *   compared with another 'oz'.
 */
export function compareToMaxRate(
  rate: number | null | undefined,
  rateUnit: string | null | undefined,
  maxRate: number | null | undefined,
  maxUnit: string | null | undefined,
  productForm?: ProductForm | null,
): RateComparison {
  const r = typeof rate === 'number' && Number.isFinite(rate) ? rate : null;
  const m = typeof maxRate === 'number' && Number.isFinite(maxRate) ? maxRate : null;

  if (r == null || r <= 0) {
    return { status: 'no_rate', rate: r, maxRate: m, ...NOT_COMPARED };
  }
  if (m == null || m <= 0) {
    // No usable max on file → informational only. Graceful degrade: never block, never error.
    return { status: 'no_label_max', rate: r, maxRate: null, ...NOT_COMPARED };
  }

  const ru = comparableUnit(rateUnit);
  const mu = comparableUnit(maxUnit);
  const rateSize = sizedUnit(rateUnit, productForm);
  const maxSize = sizedUnit(maxUnit, productForm);
  // UNIT SAFETY: both units present, and either the same kind (weight or volume) or the same unit.
  const comparable = rateSize && maxSize ? rateSize.kind === maxSize.kind : ru === mu;
  if (ru == null || mu == null || !comparable) {
    return { status: 'cannot_compare', rate: r, maxRate: m, ...NOT_COMPARED };
  }

  const converted = rateSize && maxSize && rateSize.size !== maxSize.size;
  const rateInMaxUnit = converted ? (r * rateSize.size) / maxSize.size : r;
  return {
    status: rateInMaxUnit > (converted ? m * FLOAT_SLACK : m) ? 'over' : 'within',
    rate: r, maxRate: m, comparedUnit: mu, rateInMaxUnit, combinedRate: null,
  };
}

/** One product line of a job or field invoice, with its product's label maximum. */
export interface LabelRateLine {
  product_id: string | null;
  rate_per_acre: number | null;
  rate_unit: string | null;
  max_label_rate?: number | null;
  max_label_rate_unit?: string | null;
  product_form?: ProductForm | null;
  /** The product's current form, where the line's saved product_form may be older or blank. */
  label_product_form?: ProductForm | null;
}

/**
 * Compare every line of one application, in line order. Each line's rate goes on every acre, so two lines of the
 * same product (say, our stock and the customer's) add up: when their total passes the maximum, each of them is
 * 'over' even if it is under the maximum on its own. The total is measured against each line's own maximum, since
 * a line opened before a label change can hold the older one. A line that cannot be compared is left out of the
 * total, and rates that are not per acre (per 100 gal, per cwt) are not added up.
 */
export function compareMixToMaxRates(lines: readonly LabelRateLine[]): RateComparison[] {
  const compare = (rated: LabelRateLine, max: LabelRateLine) => compareToMaxRate(
    rated.rate_per_acre, rated.rate_unit, max.max_label_rate, max.max_label_rate_unit, rated.label_product_form ?? rated.product_form,
  );
  return lines.map((line) => {
    const own = compare(line, line);
    if (own.status !== 'within' || !line.product_id || /\/|\bper\b(?!\s+ac?\b|\s+acres?\b)/.test(own.comparedUnit ?? '')) return own;
    const total = lines.reduce(
      (sum, other) => other.product_id === line.product_id ? sum + (compare(other, line).rateInMaxUnit ?? 0) : sum, 0,
    );
    return total > (own.maxRate ?? 0) * FLOAT_SLACK ? { ...own, status: 'over', combinedRate: total } : own;
  });
}

/** At least six digits, and more when fewer would round the total down to the maximum it is over. */
function totalText(total: number, max: number): string {
  let digits = 6;
  while (digits < 15 && Number(total.toPrecision(digits)) <= max) digits += 1;
  return String(Number(total.toPrecision(digits)));
}

/** What an 'over' line shows, for example "40 Dry oz > 2 lb/A". */
export function overLabelRateText(cmp: RateComparison, line: Pick<LabelRateLine, 'rate_unit' | 'max_label_rate_unit'>): string {
  const rate = cmp.combinedRate == null
    ? `${cmp.rate} ${line.rate_unit}`
    : `${totalText(cmp.combinedRate, cmp.maxRate ?? 0)} ${line.max_label_rate_unit} with this product's other lines`;
  return `${rate} > ${cmp.maxRate} ${line.max_label_rate_unit}`;
}

// ── PHI-vs-harvest-date window ────────────────────────────────────────────────

export type PhiHarvestStatus =
  /** harvest date is inside the PHI window (application + phi_days > harvest) — WARN. */
  | 'inside_window'
  /** harvest date is clear of the PHI window — OK. */
  | 'clear'
  /** can't evaluate (no PHI on file, or no harvest date) — no warning. */
  | 'unknown';

export interface PhiHarvestResult {
  status: PhiHarvestStatus;
  phiDays: number | null;
  /** YYYY-MM-DD the field could first be harvested = applicationDate + phi_days. */
  earliestHarvest: string | null;
  /** The field's planned harvest date (echoed). */
  harvestDate: string | null;
}

/** Parse a YYYY-MM-DD (or ISO) date string to a UTC-midnight Date, or null. */
function parseDateOnly(s: string | null | undefined): Date | null {
  if (!s || typeof s !== 'string') return null;
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Format a UTC Date back to YYYY-MM-DD. */
function toDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Determine whether a field's planned harvest falls inside the product's PHI window.
 *
 * earliestHarvest = applicationDate + phi_days. If the field's harvestDate is BEFORE
 * earliestHarvest, the crop would be harvested too soon after application → 'inside_window'
 * (WARN). On/after earliestHarvest → 'clear'. Missing PHI or harvest date → 'unknown'
 * (no warning — graceful). Pure + tested.
 *
 * @param phiDays          product.phi_days (NULL = not on file)
 * @param harvestDate      field_crop_history.harvest_date (the planned harvest)
 * @param applicationDate  the job's scheduled/applied date (defaults to today if blank)
 */
export function phiHarvestWarning(
  phiDays: number | null | undefined,
  harvestDate: string | null | undefined,
  applicationDate: string | null | undefined,
): PhiHarvestResult {
  const phi = typeof phiDays === 'number' && Number.isFinite(phiDays) && phiDays > 0 ? Math.floor(phiDays) : null;
  const harvest = parseDateOnly(harvestDate);
  if (phi == null || harvest == null) {
    return { status: 'unknown', phiDays: phi, earliestHarvest: null, harvestDate: harvest ? toDateOnly(harvest) : null };
  }
  const appDate = parseDateOnly(applicationDate) ?? parseDateOnly(todayInBusinessTz()); // KI-18: Chicago today, not UTC
  if (appDate == null) {
    return { status: 'unknown', phiDays: phi, earliestHarvest: null, harvestDate: toDateOnly(harvest) };
  }
  const earliest = new Date(appDate.getTime());
  earliest.setUTCDate(earliest.getUTCDate() + phi);
  return {
    status: harvest.getTime() < earliest.getTime() ? 'inside_window' : 'clear',
    phiDays: phi,
    earliestHarvest: toDateOnly(earliest),
    harvestDate: toDateOnly(harvest),
  };
}

// ── Display helpers (REI / PHI windows) ──────────────────────────────────────

/** "12 hr" / "—" for a re-entry interval. */
export function formatRei(reiHours: number | null | undefined): string {
  return typeof reiHours === 'number' && Number.isFinite(reiHours) && reiHours > 0 ? `${reiHours} hr` : '—';
}

/** "7 d" / "—" for a pre-harvest interval. */
export function formatPhi(phiDays: number | null | undefined): string {
  return typeof phiDays === 'number' && Number.isFinite(phiDays) && phiDays > 0 ? `${phiDays} d` : '—';
}

// ── Block-mode override gate ─────────────────────────────────────────────────

/**
 * In 'block' mode, does the current set of line comparisons require an admin override
 * to save? TRUE only when at least one line is over-label AND mode is 'block'. In 'warn'
 * mode this is ALWAYS false — the save is never gated. ('cannot_compare' / 'no_label_max'
 * never gate a save in any mode — graceful degrade.)
 */
export function needsOverride(
  mode: 'warn' | 'block',
  comparisons: Pick<RateComparison, 'status'>[],
): boolean {
  if (mode !== 'block') return false;
  return comparisons.some((c) => c.status === 'over');
}
