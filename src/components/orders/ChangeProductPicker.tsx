import { useMemo } from 'react';
import Button from '../ui/Button';
import ProductPickerModal from '../products/ProductPickerModal';
import { replacingText, type ChangeViewer } from '../../lib/changeProductText';
import type { ProductStock } from '../../lib/inventoryPositionLookup';
import type { Product } from '../../types';
import LineNote from './LineNote';
import PickerRowTags from './PickerRowTags';
import type { NewOrderLine } from './NewOrderLineParts';

interface Props extends ChangeViewer {
  products: Product[];
  /** The order's lines with a product; `at` is the index of the one being changed. */
  lines: NewOrderLine[];
  at: number;
  tier: number;
  stockFor: (productId: string) => ProductStock | null;
  bookingFor: (productId: string) => string | null;
  onPick: (product: Product) => void;
  onCancel: () => void;
}

/** T1.6: the product picker in change mode (board NoChg): one pick replaces the line's product, and says first what stays. */
export default function ChangeProductPicker({ products, lines, at, tier, stockFor, bookingFor, onPick, onCancel, ...viewer }: Props) {
  const sorted = useMemo(() => [...products].sort((a, b) => a.product_name.localeCompare(b.product_name)), [products]);
  const line = lines[at];
  const lineOf = (productId: string) => lines.findIndex((l, i) => i !== at && l.product_id === productId) + 1;
  const isCurrent = (product: Product) => product.id === line.product_id;
  return (
    <ProductPickerModal
      open
      onClose={onCancel}
      title={<>Change <span className="split-heading-accent">Product</span> on line {at + 1}</>}
      products={sorted}
      onPick={onPick}
      isCurrent={isCurrent}
      note={<LineNote tone="grey">Replacing <strong className="font-semibold text-nav-dark">{line.product_name}</strong>. {replacingText(line, viewer)}</LineNote>}
      footer={(
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-sm text-secondary">Pick a product to change the line.</span>
          <Button variant="secondary" onClick={onCancel} className="min-h-11 md:min-h-10">Cancel</Button>
        </div>
      )}
      trailing={(p) => (
        <PickerRowTags product={p} tier={tier} showPrice={!viewer.isFieldStaff} stock={stockFor(p.id)} booking={bookingFor(p.id)} line={lineOf(p.id)} current={isCurrent(p)} />
      )}
    />
  );
}
