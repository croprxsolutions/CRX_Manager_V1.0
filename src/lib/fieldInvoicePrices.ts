import { formatCents } from './money';

/** What a field invoice's saved lines cost where the price was looked up (a quote or a price level), not typed: by farm and product. */
export type LookedUpPrices = Map<string, { name: string; prices: string[] }>;

/** farms: whose invoice each line is on, for an invoice split between farms. payer: whose invoice it is when it is not split. */
export function lookedUpPrices(items: ReadonlyArray<Record<string, unknown>>, payer: string, farms?: ReadonlyMap<string, { id: string; name: string }>): LookedUpPrices {
  const all: LookedUpPrices = new Map();
  for (const it of items) {
    if (it.is_application_fee === true || (it.price_source !== 'quoted' && it.price_source !== 'tier')) continue;
    if (typeof it.product_id !== 'string' || typeof it.unit_price_cents !== 'number') continue;
    const farm = farms?.get(it.invoice_id as string);
    const key = `${farm?.id ?? payer}|${it.product_id}`;
    const known = all.get(key) ?? { name: `${(it.description as string) || 'a chemical'}${farm ? ` for ${farm.name}` : ''}`, prices: [] };
    const price = `${formatCents(it.unit_price_cents)}${it.unit_size ? ` per ${it.unit_size as string}` : ''}`;
    if (!known.prices.includes(price)) known.prices.push(price);
    all.set(key, known);
  }
  return all;
}

/** Every save looks prices up again. What to tell the person when one that was not typed came out different, or null. */
export function changedPricesMessage(invoice: string, before: LookedUpPrices, after: LookedUpPrices): string | null {
  const say = (prices: string[]) => [...prices].sort().join(' and ');
  const changed = [...after].flatMap(([key, now]) => {
    const was = before.get(key);
    return was && say(was.prices) !== say(now.prices) ? [`${now.name} was ${say(was.prices)} and is now ${say(now.prices)}`] : [];
  });
  return changed.length === 0 ? null
    : `Invoice ${invoice}: saving looked the prices up again. ${changed.join('; ')}. Check this before you post. If a farm should pay its quote, correct the quote, then save again.`;
}
