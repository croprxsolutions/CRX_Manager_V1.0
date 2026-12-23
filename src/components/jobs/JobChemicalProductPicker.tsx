import SearchableSelect from '../ui/SearchableSelect';
import {
  ProductOptionDetails,
  productOptionLabel,
  type ProductOptionPresentationModel,
} from '../products/ProductOptionPresentation';

export function JobChemicalProductPicker({
  products,
  current,
  value,
  onChange,
  disabled = false,
}: {
  products: ProductOptionPresentationModel[];
  /** The line's own product. A discontinued one is not in `products`; unlisted, the box would look empty and leaving it would clear the line. */
  current?: ProductOptionPresentationModel;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const active = products.find((product) => product.id === value);
  const selected = active ?? current;
  const listed = active || !current ? products : [current, ...products];
  return (
    <>
      <SearchableSelect
        options={listed.map((product) => ({
          value: product.id,
          label: productOptionLabel(product),
        }))}
        value={value}
        // Choosing the same discontinued product again changes nothing: its catalog details are not in `products` to refill from.
        onChange={(next) => { if (active || next !== value) onChange(next); }}
        disabled={disabled}
        placeholder="Select product..."
      />
      {selected && <ProductOptionDetails product={selected} />}
    </>
  );
}
