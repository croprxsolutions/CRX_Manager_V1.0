/**
 * Quote Page Upgrades PR 7 ("building passes fast"): pure helpers for the quote screen's
 * section (pass) controls. Contract: docs/plans/2026-12-11-quote-building-passes-CONTRACT.md.
 * Nothing here talks to the server: every change is local until the normal save_quote save.
 */
import { computeQuoteTotals, exactRound2, type CalcItem } from './quoteCalc';

/** E3: the section-name suggestions (Mason, 2026-12-07). Free typing stays allowed. */
export const SECTION_NAME_SUGGESTIONS = [
  'Burndown',
  'Pre-emerge corn',
  'Post-emerge corn',
  'Pre-emerge soybean',
  'Post-emerge soybean',
  'Fungicide corn',
  'Fungicide soybean',
  'Side dress',
  'Seed treatment',
] as const;

type PassItem = {
  _key: string;
  id?: string;
  product_id: string;
  sort_order: number;
  price_override: number | null;
  quoted_cost?: unknown;
  use_todays_price?: boolean;
  grower_confirmed_cents?: number;
};

type PassSection<I extends PassItem> = {
  _key: string;
  id?: string;
  section_name: string;
  sort_order: number;
  confidence?: string | null;
  confidence_set_at_switch_on?: boolean;
  confidence_reviewed?: boolean;
  confidence_loaded?: string | null;
  items: I[];
};

type DroppedItemFields = 'id' | 'quoted_cost' | 'use_todays_price' | 'grower_confirmed_cents';
type DroppedSectionFields = 'id' | 'confidence_set_at_switch_on' | 'confidence_reviewed' | 'confidence_loaded' | 'items';
export type CopiedItem<I extends PassItem> = Omit<I, DroppedItemFields>;
export type CopiedSection<I extends PassItem, S extends PassSection<I>> = Omit<S, DroppedSectionFields> & { items: CopiedItem<I>[] };

/** E2: a copy's name: "<name> (copy)", or "Untitled section (copy)" for a blank name. */
export function sectionCopyName(name: string): string {
  return `${name.trim() || 'Untitled section'} (copy)`;
}

/**
 * E2 Duplicate: a clean, unsaved copy of a section at Just quoting. Fresh keys for it and each
 * line; no saved ids, level, switch-on tag or reviewed flag; lines with no product left out (they
 * are never saved). Each line keeps what the rep entered (rate, units, typed quantity, notes and
 * its acres state) and drops its manual price, "today's price" choice, grower tick and recorded
 * cost, so the caller's reprice gives today's tier price and cost. Appended last (sort_order
 * renumbered by appendSection); the caller reprices the lines.
 */
export function copySection<I extends PassItem, S extends PassSection<I>>(
  sec: S,
  newKey: () => string,
): CopiedSection<I, S> {
  const { id: _id, confidence_set_at_switch_on: _tag, confidence_reviewed: _reviewed, confidence_loaded: _loaded, items, ...rest } = sec;
  const copiedItems = items
    .filter((item) => !!item.product_id)
    .map((item, index): CopiedItem<I> => {
      const { id: _itemId, quoted_cost: _cost, use_todays_price: _today, grower_confirmed_cents: _tick, ...kept } = item;
      return { ...kept, _key: newKey(), sort_order: index + 1, price_override: null };
    });
  return { ...rest, _key: newKey(), section_name: sectionCopyName(sec.section_name), confidence: null, items: copiedItems };
}

/** Appends a section last and renumbers sort_order 1..n (the server keeps payload order). */
export function appendSection<T extends { sort_order: number }>(sections: T[], added: T): T[] {
  return [...sections, added].map((sec, index) => ({ ...sec, sort_order: index + 1 }));
}

/**
 * E2 Move: why a section cannot move one place up or down, or null when it can. A section with a
 * live job keeps its place, and no section may move past one (save_quote refuses
 * SECTION_HAS_JOB_LOCKED); swapping two neighbours without a live job changes no job section's
 * "sections above".
 */
export function moveBlockedReason<T extends { _key: string; items?: { product_id?: string | null }[] }>(
  sections: T[],
  key: string,
  direction: 'up' | 'down',
  hasLiveJob: (sec: T) => boolean,
  sentQuote = false,
): string | null {
  const index = sections.findIndex((sec) => sec._key === key);
  if (index < 0) return 'This section is not on the quote.';
  const target = direction === 'up' ? index - 1 : index + 1;
  if (sections.length === 1) return 'This is the only section.';
  if (target < 0) return 'Already the first section.';
  if (target >= sections.length) return 'Already the last section.';
  if (hasLiveJob(sections[index])) return 'A section with a scheduled job keeps its place.';
  if (hasLiveJob(sections[target])) return 'Cannot move past a section with a scheduled job.';
  // Draws that name no line take a product from its passes in section order, so swapping two passes
  // that share a product would change which sent price the next order uses (Sol, PR 7).
  if (sentQuote) {
    const mine = new Set((sections[index].items ?? []).map((item) => item.product_id).filter(Boolean));
    if ((sections[target].items ?? []).some((item) => item.product_id && mine.has(item.product_id))) {
      return 'On a sent quote, passes with the same product keep their order.';
    }
  }
  return null;
}

/** Swaps a section with its neighbour and renumbers sort_order 1..n; anything else stays as is. */
export function moveSection<T extends { _key: string; sort_order: number }>(
  sections: T[],
  key: string,
  direction: 'up' | 'down',
): T[] {
  const index = sections.findIndex((sec) => sec._key === key);
  const target = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= sections.length) return sections;
  const next = [...sections];
  [next[index], next[target]] = [next[target], next[index]];
  return next.map((sec, i) => ({ ...sec, sort_order: i + 1 }));
}

/** E1: parses the section Acres box like a line's Acres box; null unless a number > 0. */
export function parseSectionAcres(value: string): number | null {
  const acres = parseFloat(value);
  return Number.isFinite(acres) && acres > 0 ? acres : null;
}

type AcresItem = {
  _key: string;
  product_id: string;
  acres: number | null;
  acres_source?: 'field' | 'typed';
  acres_prefill?: string;
  acres_confirmed?: boolean;
};

/**
 * E1 "Fill blank lines": sets `acres` on product lines whose acres are blank or 0 (as the field
 * fill does), plus lines this box filled since the last save or reload (`boxFilled`: key -> the
 * acres it set, still unchanged), so a typo is fixed by filling again. Marked typed, never "from
 * field", with no check hint. Other acres and typed quantities are never touched (a typed-quantity
 * line keeps calc_mode; the caller's reprice keeps its quantity). Returns the keys it changed.
 */
export function fillBlankAcres<I extends AcresItem>(
  items: I[],
  acres: number,
  boxFilled: ReadonlyMap<string, number>,
): { items: I[]; changed: string[] } {
  const changed: string[] = [];
  const next = items.map((item) => {
    if (!item.product_id) return item;
    const blank = (item.acres ?? 0) === 0;
    const refill = boxFilled.get(item._key) === item.acres;
    if (!blank && !refill) return item;
    changed.push(item._key);
    return { ...item, acres, acres_source: 'typed' as const, acres_prefill: undefined, acres_confirmed: undefined };
  });
  return { items: next, changed };
}

export type PassPerAcre = { kind: 'per_acre'; dollars: number } | { kind: 'mixed' } | null;

/**
 * F2: a pass's selling price per acre, from the lines Save sends (those with a product). Shown
 * only when every such line has the same acres > 0 and none is missing its tier price; "mixed"
 * when all have acres > 0 but they differ; otherwise nothing. The total is the page's exact-cents
 * rule (computeQuoteTotals), divided once with exactRound2. Never uses cost.
 */
export function passPerAcre<I extends CalcItem>(items: I[], missingPrice: (item: I) => boolean): PassPerAcre {
  const counted = items.filter((item) => !!item.product_id);
  if (counted.length === 0) return null;
  if (counted.some((item) => item.acres == null || !Number.isFinite(item.acres) || item.acres <= 0)) return null;
  const acres = counted[0].acres as number;
  if (counted.some((item) => item.acres !== acres)) return { kind: 'mixed' };
  if (counted.some(missingPrice)) return null;
  return { kind: 'per_acre', dollars: exactRound2([computeQuoteTotals(counted).totalPrice], [acres]) };
}
