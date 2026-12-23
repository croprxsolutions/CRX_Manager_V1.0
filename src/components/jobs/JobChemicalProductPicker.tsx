import { useState } from 'react';
import SearchableSelect from '../ui/SearchableSelect';
import {
  ProductOptionDetails,
  productOptionLabel,
  type ProductOptionPresentationModel,
} from '../products/ProductOptionPresentation';

export function JobChemicalProductPicker({
  products,
  current,
  savedName,
  value,
  onChange,
  disabled = false,
}: {
  products: ProductOptionPresentationModel[];
  /** The line's own product. A discontinued one is not in `products`; unlisted, the box would look empty. */
  current?: ProductOptionPresentationModel;
  /** Names the line's product while `current` is still loading. */
  savedName?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const active = products.find((product) => product.id === value);
  const [clears, setClears] = useState(0);
  const selected = active ?? current;
  const unlisted = active || !value ? null : current ?? { id: value, product_name: savedName || null };
  const listed = unlisted ? [unlisted, ...products] : products;
  return (
    <>
      <SearchableSelect
        key={clears}
        options={listed.map((product) => ({
          value: product.id,
          label: productOptionLabel(product),
        }))}
        value={value}
        onChange={(next) => {
          // The line keeps its product when the box is emptied, so the box is drawn again with its name.
          if (!next) setClears((n) => n + 1);
          onChange(next);
        }}
        disabled={disabled}
        placeholder="Select product..."
      />
      {selected && <ProductOptionDetails product={selected} />}
    </>
  );
}
