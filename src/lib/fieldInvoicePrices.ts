import { formatCents } from './money';

/** What a field invoice's saved product lines cost, by farm and product. typed: every one of them has a typed price, not a quote's or a level's. */
export type LinePrices = Map<string, { name: string; farm: string; prices: string[]; typed: boolean }>;

/** farms: whose invoice each line is on, for an invoice split between farms. payer: whose invoice it is when it is not split. */
export function linePrices(items: ReadonlyArray<Record<string, unknown>>, payer: string, farms?: ReadonlyMap<string, { id: string; name: string }>): LinePrices {
  const all: LinePrices = new Map();
  for (const it of items) {
    const typed = it.price_source === 'manual';
    if (it.is_application_fee === true || (!typed && it.price_source !== 'quoted' && it.price_source !== 'tier')) continue;
    if (typeof it.product_id !== 'string' || typeof it.unit_price_cents !== 'number') continue;
    const farm = farms?.get(it.invoice_id as string);
    const farmId = farm?.id ?? payer;
    const key = `${farmId}|${it.product_id}`;
    const known = all.get(key) ?? { name: `${(it.description as string) || 'a chemical'}${farm ? ` for ${farm.name}` : ''}`, farm: farmId, prices: [], typed: true };
    const price = `${formatCents(it.unit_price_cents)}${it.unit_size ? ` per ${it.unit_size as string}` : ''}`;
    if (!known.prices.includes(price)) known.prices.push(price);
    known.typed = known.typed && typed;
    all.set(key, known);
  }
  return all;
}

/**
 * What to tell the person when a save changed a price, or null. Every save looks prices up again, and a typed price is for every farm on the
 * invoice. A price typed on an invoice for one farm is what the person just did, so it is not repeated. farms: how many farms the invoice is for,
 * when the lines do not show it.
 */
export function changedPricesMessage(invoice: string, before: LinePrices, after: LinePrices, farms = new Set([...after.values()].map((line) => line.farm)).size): string | null {
  const say = (prices: string[]) => [...prices].sort().join(' and ');
  const oneFarm = farms < 2;
  const changed = [...after].flatMap(([key, now]) => {
    const was = before.get(key);
    if (!was || say(was.prices) === say(now.prices) || (now.typed && oneFarm)) return [];
    return [{ typed: now.typed, text: `${now.name} was ${say(was.prices)} and is now ${say(now.prices)}` }];
  });
  if (changed.length === 0) return null;
  const typed = changed.some((line) => line.typed);
  const lookedUp = changed.some((line) => !line.typed);
  return [`Invoice ${invoice}:`, lookedUp && 'saving looked the prices up again.', typed && 'a typed price is for every farm on the invoice.',
    `${changed.map((line) => line.text).join('; ')}.`, 'Check this before you post.',
    lookedUp && 'If a farm should pay its quote, correct the quote, then save again.'].filter(Boolean).join(' ');
}
