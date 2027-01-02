import { Check } from 'lucide-react';
import { formatUSD } from '../../lib/money';
import { getQuoteTierPrice, isTierPriceMissing } from '../../lib/quoteCalc';
import { netColor, type ProductStock } from '../../lib/inventoryPositionLookup';
import type { Product } from '../../types';

const TAG = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium';

interface Props {
  product: Product;
  tier: number;
  showPrice: boolean;
  stock: ProductStock | null;
  /** The open booking the product is on ("Q-1042"), or null. */
  booking: string | null;
  /** The line the product is already on, or 0. */
  line: number;
  /** T1.6 Change product: the line's product now. */
  current?: boolean;
}

/** T1.6: the right-hand details of a New Order picker row: tier price, stock, and the booking and order tags. */
export default function PickerRowTags({ product, tier, showPrice, stock, booking, line, current }: Props) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {showPrice && (isTierPriceMissing(product, tier)
        ? <span className="text-amber-800">No tier price</span>
        : <span className="tabular-nums text-crx-green">Tier {tier} {formatUSD(getQuoteTierPrice(product, tier))}</span>)}
      {stock && <span className="tabular-nums">On Floor: {stock.onFloor.toLocaleString()}</span>}
      {stock && <span className={`tabular-nums ${netColor(stock.net)}`}>Net: {stock.net.toLocaleString()}</span>}
      {current && <span className={`${TAG} bg-crx-green-light text-crx-green`}><Check className="h-3.5 w-3.5" aria-hidden="true" />This line now</span>}
      {booking && !current && <span className={`${TAG} bg-sky-50 text-sky-800`}>On booking {booking}</span>}
      {line > 0 && <span className={`${TAG} bg-gray-100 text-nav-dark`}>On order · line {line}</span>}
    </span>
  );
}
