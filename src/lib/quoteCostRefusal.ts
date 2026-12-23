import { hasRpcCode, rpcCodeDetail, RpcErrorCodes } from './db';
import { sanitizeError } from './errorSanitizer';

/**
 * A quote save refused over a line's cost or a no-cost item's price, in plain words; null when the error is something
 * else. The database names the product only by id, so its name comes from the products the screen already loaded.
 */
export function quoteCostRefusalMessage(error: unknown, products: ReadonlyArray<{ id: string; product_name: string }>): string | null {
  if (hasRpcCode(error, RpcErrorCodes.PRICE_FIXED_AT_ZERO)) {
    const name = products.find((p) => p.id === rpcCodeDetail(error, RpcErrorCodes.PRICE_FIXED_AT_ZERO))?.product_name;
    return name
      ? `Nothing was saved. ${name} is always given at $0. Set its price to $0.00, then save again.`
      : sanitizeError(error);
  }
  if (hasRpcCode(error, RpcErrorCodes.COST_BASIS_REQUIRED)) {
    const name = products.find((p) => p.id === rpcCodeDetail(error, RpcErrorCodes.COST_BASIS_REQUIRED))?.product_name;
    return `Nothing was saved. ${name ?? 'A product on this quote'} has no cost it can be quoted with. Ask an admin to check its cost on the product page, then save again.`;
  }
  return null;
}
