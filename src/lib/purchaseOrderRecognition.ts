import { parseDollarsToCents } from './parseCents';

// Use only whole OCR tokens. A partial match can turn a pack size into the order
// quantity, or drop the last digits from a fractional-cent supplier price.
const purchaseOrderUnit = /^(?:GL|GALS?|GALLONS?|KG|L|CS|BX|BOX|PAILS?|LBS?|OZ|QT|QUART|PT|PINT|CASES?|EA|EACH|TON|BAGS?|JUGS?|DRUMS?|TOTE)$/i;
const decimal = /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/;
const packLabel = /(?:\b(?:pack|pkg|size|pack of)\s*[:=-]?|\s-|\d\s*[x×])\s*$/i;
const date = /^\d{1,2}\/\d{1,2}\/\d{4}\s+/;

function supplierAmount(token: string) {
  const text = token.replace(/^\$/, '');
  return decimal.test(text) ? text.replaceAll(',', '') : null;
}

// Compare the supplier's own figures to the nearest cent without changing
// the unit price. Fractional-cent prices still need an explicit admin edit.
function matchesLineTotal(quantity: string, price: string, cents: number) {
  const places = (value: string) => value.split('.')[1]?.length ?? 0;
  const scale = 10n ** BigInt(places(quantity) + places(price));
  const product = BigInt(quantity.replace('.', '')) * BigInt(price.replace('.', '')) * 100n;
  return (product + scale / 2n) / scale === BigInt(cents);
}

function orderColumns(tokens: string[], at: number) {
  const rawQuantity = tokens[at - 1].replaceAll(',', '');
  const quantity = Number(rawQuantity);
  if (quantity <= 0 || !Number.isFinite(quantity) || quantity > Number.MAX_SAFE_INTEGER
    || String(quantity) !== rawQuantity.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')) return null;

  const name = tokens.slice(0, at - 1);
  const description = name.join(' ');
  if (/^(?:grand total|subtotal|total|tax|balance due|freight|shipping)$/i.test(description)
    || packLabel.test(description) || description.includes('$')) return null;
  for (let i = 1; i < name.length; i++) {
    if (purchaseOrderUnit.test(name[i]) && decimal.test(name[i - 1])
      && !packLabel.test(name.slice(0, i - 1).join(' '))) return null;
  }
  return { rawQuantity, quantity, description };
}

function orderAmounts(tokens: string[], at: number, rawQuantity: string, dated: boolean) {
  const price = supplierAmount(tokens[at + 1]);
  if (price === null || price.length > 40 || !Number.isFinite(Number(price))) return null;
  const rest = tokens.slice(at + 2);
  const repeatedUnit = purchaseOrderUnit.test(rest[0]) && rest[0].toUpperCase() === tokens[at].toUpperCase() && dated;
  if (repeatedUnit) rest.shift();
  const extended = rest.length ? supplierAmount(rest[0]) : null;
  if (extended === null && !Number.isInteger(Number(rawQuantity))) return null;
  if (!tokens[at + 1].startsWith('$') && !/\.\d{2,}$/.test(price)) return null;
  if (extended !== null) {
    // "2 GAL 18.00 $36.00" can mean 18 jugs, even when 2 × 18 matches.
    if (!tokens[at + 1].startsWith('$') && !repeatedUnit) return null;
    const total = parseDollarsToCents(extended);
    if (total === null || !Number.isSafeInteger(total)
      || !matchesLineTotal(rawQuantity, price, total)) return null;
    rest.shift();
  }
  return { price, extended, rest };
}

export function recognizePurchaseOrderLine(line: string) {
  const row = line.trim().replace(date, '').replace(/\$\s+(?=\d)/g, '$');
  const tokens = row.split(/\s+/);
  // A unit immediately followed by a price ends the quantity column.
  // "Sample Pack 4 EA 12 CASE $10.00" belongs to CASE, not EA.
  const at = tokens.findIndex((t, i) => i > 0 && purchaseOrderUnit.test(t)
    && decimal.test(tokens[i - 1]) && supplierAmount(tokens[i + 1] ?? '') !== null
    && (!purchaseOrderUnit.test(tokens[i + 2] ?? '') || (date.test(line.trim()) && t.toUpperCase() === 'GL' && tokens[i + 2].toUpperCase() === 'GL')));
  if (at < 2) return null;
  const columns = orderColumns(tokens, at);
  if (!columns) return null;
  const { rawQuantity, quantity, description } = columns;
  const amounts = orderAmounts(tokens, at, rawQuantity, date.test(line.trim()));
  if (!amounts) return null;
  const { price, extended, rest } = amounts;

  // Only a recognizable address may follow the amounts, never another product.
  const suffix = rest.join(' ');
  if (suffix && (!/^(?:ship (?:to|here)\b|\d+\s+.+\b(?:ave|avenue|street|st|rd|road|lane|ln|drive|dr|hwy)\b)/i.test(suffix)
    || /[$]|\d+\.\d+/.test(suffix) || rest.some(t => purchaseOrderUnit.test(t)))) return null;

  return {
    product_name: date.test(line.trim()) ? description.replace(/\s+\d+-\d+(?:-\d+)?$/, '') : description,
    quantity,
    unit_size: tokens[at],
    unit_cost_text: price,
    extended_total_text: extended,
    hasTotal: extended !== null,
  };
}
