// 20270501100000: no-cost item refusals. A no-cost item is sold at exactly $0; that refusal carries only the
// product id (never its cost). The others carry a sentence after the code that names the product and the fix.
function noCostItemMessage(message: string): string | null {
  if (/^PRICE_FIXED_AT_ZERO(?::|$)/.test(message)) {
    return 'Nothing was saved. A product on this line is always given at $0. Set its price to $0.00, then save again.';
  }
  if (/^NO_COST_ITEM_(?:PERMANENT|COST_LOCKED|PRICE_LOCKED|COST_NOT_ZERO|PRICE_NOT_ZERO|NOT_NEW|HAS_HISTORY|REASON_REQUIRED|REASON_TOO_LONG|RPC_REQUIRED):/.test(message)) {
    return `Nothing was saved. ${message.slice(message.indexOf(':') + 1).replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()}`;
  }
  return null;
}

/** The database's refusals about one product, in plain words; null when the message is about something else. */
export function productRefusalMessage(message: string): string | null {
  if (/^PRODUCT_INACTIVE(?::|$)/.test(message)) {
    return message.slice('PRODUCT_INACTIVE'.length).replace(/^:\s*/, '').trim()
      || 'This product is turned off. Ask an admin to reactivate it.';
  }
  return noCostItemMessage(message);
}
