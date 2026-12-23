// Plain-English wording for Split stock refusals (split_product_stock, 20270416060000).
const MESSAGES: Record<string, string> = {
  AUTH_REQUIRED: 'Your sign-in has ended. Sign in again, then retry.',
  STOCK_SPLIT_ROLE_REQUIRED: 'Only admins and Office can split stock.',
  STOCK_SPLIT_PRODUCTS_PAGE_OFF: 'Your Products page is turned off in Page Access, so you cannot split stock. Ask an admin.',
  STOCK_SPLIT_PRODUCT_REQUIRED: 'Choose the product to move the stock to.',
  STOCK_SPLIT_SAME_PRODUCT: 'Choose a different product to move the stock to.',
  STOCK_SPLIT_PRODUCT_NOT_FOUND: 'One of these products no longer exists. Reload the page.',
  STOCK_SPLIT_INACTIVE: 'Both products must be active.',
  STOCK_SPLIT_FORM: 'Both products must be the same form (both liquid or both dry).',
  STOCK_SPLIT_PACKAGING: 'Both products must be stocked in the same unit and the same container size.',
  STOCK_SPLIT_BRANDS_REQUIRED: 'Both products need a parent with at least one active brand.',
  STOCK_SPLIT_BRANDS_DIFFER: "The brands don't match: one product's brands (name and EPA number) must include all of the other's.",
  STOCK_SPLIT_CONTAINERS_INVALID: 'Enter a whole number of containers, 1 or more.',
  STOCK_SPLIT_NOT_ALLOWED: 'Stock cannot be moved between these two products. Ask an admin.',
  STOCK_SPLIT_NO_STOCK: 'This product has no stock at Main Warehouse.',
  STOCK_SPLIT_COUNT_OPEN: 'A stock count that includes one of these products is open. Finish or cancel the count first.',
  STOCK_SPLIT_BUSY: 'Another stock change is in progress. Wait a moment, then confirm again.',
  STOCK_SPLIT_HISTORY_MISMATCH: 'Stock history does not match on-hand for one of these products, so it cannot be split. Ask an admin to check the stock history.',
  STOCK_SPLIT_PREVIEW_REQUIRED: 'Preview the split, then confirm it.',
  STOCK_SPLIT_PREVIEW_CHANGED: 'Stock, bookings, brands or products changed since your preview. Check the new numbers below, then confirm again.',
  LOT_TOO_LONG: 'Keep the lot number to 100 characters.',
  REASON_REQUIRED: 'Say why you are splitting this stock.',
  REASON_TOO_LONG: 'Keep the reason to 1000 characters.',
  IDEMPOTENCY_PAYLOAD_MISMATCH: 'This attempt was already used for a different split. Close the dialog and start again.',
};

/** Plain-English text for a split refusal; `code` is the database's leading token, if any. */
export const isKnownSplitRefusal = (code: string | null) => code === 'STOCK_SPLIT_NOT_FREE' || (code !== null && code in MESSAGES);

export function splitErrorMessage(err: unknown): { code: string | null; message: string } {
  const raw = err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
    ? (err as { message: string }).message : '';
  const match = /^([A-Z][A-Z0-9_]*)(?::\s*([\s\S]*))?$/.exec(raw);
  const code = match?.[1] ?? null;
  // The database's own sentence already gives the free, booked and held amounts.
  if (code === 'STOCK_SPLIT_NOT_FREE') return { code, message: `Not enough free stock: ${match?.[2] || 'some of it is booked or held'}.` };
  if (code && MESSAGES[code]) return { code, message: MESSAGES[code] };
  return { code, message: 'Could not reach CRX or the split failed. Try again; the same split is never moved twice.' };
}
