import { useMemo, useRef, useState } from 'react';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';
import ProductPickerModal from '../products/ProductPickerModal';
import { formatUSD } from '../../lib/money';
import { getQuoteTierPrice, isTierPriceMissing } from '../../lib/quoteCalc';
import { netColor, type ProductStock } from '../../lib/inventoryPositionLookup';
import type { Product } from '../../types';

const IDLE_STATUS = 'Picking a product that is already on the order adds a second line and says so here.';

interface Props {
  open: boolean;
  /** The page's whole product list; shown A to Z. */
  products: Product[];
  /** The order's lines with a product, in line order (line N = index + 1). */
  lines: ReadonlyArray<{ product_id: string }>;
  /** The order total in dollars, or null for someone who sees no prices. */
  totalDollars: number | null;
  /** A rush order: the footer says "Priced later" instead of a total, as the create bar does. */
  priceLater: boolean;
  tier: number;
  stockFor: (productId: string) => ProductStock | null;
  /** The open booking a product is on ("Q-1042"), or null. */
  bookingFor: (productId: string) => string | null;
  /** Adds a line for the product; answers its key and its 1-based line number. */
  onAdd: (product: Product) => { key: string; line: number };
  /** Closes the picker; `firstAddedKey` is the first line added while it was open, or null. */
  onClose: (firstAddedKey: string | null) => void;
}

const tagClass = 'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium';

/**
 * T1.6: New Order's wrapper round the quote page's product picker: kept open for several picks, each pick a line,
 * row tags for products already on the order or on a booking, and a footer with the line count, total and Done.
 */
export default function NewOrderPicker({ open, products, lines, totalDollars, priceLater, tier, stockFor, bookingFor, onAdd, onClose }: Props) {
  const { toast } = useToast();
  const [keepOpen, setKeepOpen] = useState(true);
  const [status, setStatus] = useState(IDLE_STATUS);
  const firstAdded = useRef<string | null>(null);
  const sorted = useMemo(() => [...products].sort((a, b) => a.product_name.localeCompare(b.product_name)), [products]);
  const lineOf = (productId: string) => lines.map((l) => l.product_id).lastIndexOf(productId) + 1;

  const close = () => {
    const first = firstAdded.current;
    firstAdded.current = null;
    setStatus(IDLE_STATUS);
    onClose(first);
  };

  const pick = (product: Product) => {
    const before = lineOf(product.id);
    const added = onAdd(product);
    // A pick that fills an old draft's empty line above moves the existing line down one.
    const already = before && added.line <= before ? before + 1 : before;
    firstAdded.current ??= added.key;
    const repeat = already
      ? `${product.product_name} is already on line ${already}: added again as line ${added.line}. Change one quantity or remove a line if that was a slip.`
      : null;
    setStatus(repeat ?? IDLE_STATUS);
    if (keepOpen) return;
    // The picker closes with this pick, and its status line with it.
    if (repeat) toast('info', repeat);
    close();
  };

  const count = lines.length;
  const footer = (
    <div className="flex w-full items-center justify-between gap-3">
      <span className="text-sm text-secondary tabular-nums">
        {count} {count === 1 ? 'line' : 'lines'}<span className="max-md:hidden"> on this order</span>
        {totalDollars !== null && ` · ${priceLater ? 'Priced later' : formatUSD(totalDollars)}`}
      </span>
      <Button onClick={close} className="min-h-11 md:min-h-10">Done</Button>
    </div>
  );

  // Mounted only while open, so each opening starts with a clean search and filters (the quote page keeps its own).
  if (!open) return null;
  return (
    <ProductPickerModal
      open
      onClose={close}
      products={sorted}
      onPick={pick}
      keepOpen={keepOpen}
      onKeepOpenChange={setKeepOpen}
      status={status}
      footer={footer}
      trailing={(p) => {
        const booking = bookingFor(p.id);
        const line = lineOf(p.id);
        const stock = stockFor(p.id);
        return (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {totalDollars !== null && (isTierPriceMissing(p, tier)
              ? <span className="text-amber-800">No tier price</span>
              : <span className="tabular-nums text-crx-green">Tier {tier} {formatUSD(getQuoteTierPrice(p, tier))}</span>)}
            {stock && <span className="tabular-nums">On Floor: {stock.onFloor.toLocaleString()}</span>}
            {stock && <span className={`tabular-nums ${netColor(stock.net)}`}>Net: {stock.net.toLocaleString()}</span>}
            {booking && <span className={`${tagClass} bg-sky-50 text-sky-800`}>On booking {booking}</span>}
            {line > 0 && <span className={`${tagClass} bg-gray-100 text-nav-dark`}>On order · line {line}</span>}
          </span>
        );
      }}
    />
  );
}
