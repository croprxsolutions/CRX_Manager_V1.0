import type { ApplicationProduct } from '../types';

/**
 * One product of a filed spray record as text for a CSV or PDF, with the EPA number filed with it.
 * A record filed without a number (an adjuvant, or an older record) shows none; today's product card never fills it in.
 */
export function filedProductText(product: Partial<Pick<ApplicationProduct, 'product_name' | 'epa_registration'>>, amount?: string): string {
  const epa = typeof product.epa_registration === 'string' ? product.epa_registration.trim() : '';
  return [product.product_name, amount && `(${amount})`, epa && `[EPA ${epa}]`].filter(Boolean).join(' ');
}
