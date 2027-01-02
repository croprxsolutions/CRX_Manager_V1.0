import type { ReactNode } from 'react';
import { CostAgeDot } from './CostAgeDot';
import { ProductOptionDetails, type ProductOptionPresentationModel } from './ProductOptionPresentation';

/** Shared responsive result row for transactional Product search pickers. */
export function ProductSearchResultRow({ product, onClick, trailing, current = false }: {
  product: ProductOptionPresentationModel;
  onClick: () => void;
  trailing: ReactNode;
  /** T1.6: the product being replaced: shown, reachable, never picked. */
  current?: boolean;
}) {
  return <button
    type="button"
    onClick={current ? undefined : onClick}
    aria-disabled={current || undefined}
    className={`${current ? 'cursor-not-allowed bg-gray-100' : 'hover:bg-gray-50'} w-full min-w-0 text-left px-3 py-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between`}
  >
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-nav-dark">{product.product_name}<CostAgeDot productId={product.id} /></div>
      <ProductOptionDetails product={product} />
    </div>
    <div className="text-left text-xs text-secondary sm:text-right">{trailing}</div>
  </button>;
}
