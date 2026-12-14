import { useState } from 'react';
import Button from '../ui/Button';
import { ProductSearchResultRow } from '../products/ProductSearchResultRow';
import type { ProductOptionPresentationModel } from '../products/ProductOptionPresentation';
import { formatUSD as fmt } from '../../lib/money';
import type { Product } from '../../types';

export type PickerProduct = Product & ProductOptionPresentationModel;

interface NewPurchaseOrderProductPickerProps {
  products: PickerProduct[];
  isAdmin: boolean;
  productsLoadFailed: boolean;
  onSelect: (product: PickerProduct) => void;
  onClose: () => void;
}

export default function NewPurchaseOrderProductPicker({
  products,
  isAdmin,
  productsLoadFailed,
  onSelect,
  onClose,
}: NewPurchaseOrderProductPickerProps) {
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const filteredProducts = products.filter((product) => !normalizedQuery
    || product.product_name.toLowerCase().includes(normalizedQuery)
    || !!product.sku?.toLowerCase().includes(normalizedQuery)
    || !!product.vendor?.toLowerCase().includes(normalizedQuery));

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg">
        <div className="p-5 border-b border-gray-100">
          <h3 className="text-lg font-semibold font-heading text-nav-dark">
            Select <span className="split-heading-accent">Product</span>
          </h3>
        </div>
        <div className="p-5">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green mb-3"
            placeholder="Search by name, SKU, or vendor..."
            // eslint-disable-next-line jsx-a11y/no-autofocus -- search input in just-opened picker; user expects to type immediately
            autoFocus
          />
          <div className="max-h-64 overflow-y-auto divide-y divide-gray-50">
            {filteredProducts.length === 0 ? (
              <p className="text-sm text-secondary py-4 text-center">
                {productsLoadFailed ? 'Products could not be loaded. Close this and use Retry.' : 'No products found'}
              </p>
            ) : filteredProducts.map((product) => (
              <ProductSearchResultRow
                key={product.id}
                product={product}
                onClick={() => onSelect(product)}
                trailing={isAdmin ? fmt(product.current_cost || 0) : undefined}
              />
            ))}
          </div>
        </div>
        <div className="p-5 border-t border-gray-100 flex justify-end">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </div>
  );
}
