import { useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';
import Input from '../ui/Input';
import NumberBox from '../quotes/NumberBox';
import { formatUSD } from '../../lib/money';
import { netColor, type ProductStock } from '../../lib/inventoryPositionLookup';
import type { Product } from '../../types';

/** A New Order line, as the page keeps it, saves it in its draft and sends it (`typed_unit` and `notes` are never sent). */
export interface NewOrderLine {
  _key: string;
  product_id: string;
  product_name: string;
  quantity: number;
  price_per_unit: number;
  price_override: number | null;
  unit_cost: number;
  unit_size: string | null;
  /** The unit the quantity was typed in, kept from the first change of product or unit size until the quantity is edited; the line asks while its own unit is another. */
  typed_unit?: string | null;
  /** From drafts of the page before T1.6 only: no order stores it, so no box offers it. */
  notes: string | null;
  profit: number;
  net_margin: number;
  total_price: number;
}

/** What the table and the cards both take: the page's lines and its own handlers. */
export interface NewOrderLinesProps {
  /** The lines with a product, in pick order. */
  items: NewOrderLine[];
  productFor: (productId: string) => Product | undefined;
  /** Null when the stock read failed: no figure is shown, never a 0 nobody read. */
  stockFor: (productId: string) => ProductStock | null;
  /** The tier price the line resets to. */
  tierPriceFor: (item: NewOrderLine) => number;
  /** The "no tier price" warning for the line, or null. */
  tierWarningFor: (item: NewOrderLine) => string | null;
  /** The booking or quote notice under the line; its id goes on the Quantity and Price boxes. */
  noticeFor: (item: NewOrderLine) => { id: string; node: ReactNode } | null;
  isAdmin: boolean;
  isFieldStaff: boolean;
  priceLater: boolean;
  updateItem: (key: string, field: keyof NewOrderLine, value: string | number | null) => void;
  typePrice: (item: NewOrderLine, value: number) => void;
  updateItemFields: (key: string, updates: Partial<NewOrderLine>) => void;
  removeItem: (key: string) => void;
  /** Opens the picker that changes this line's product. */
  onChangeProduct: (key: string) => void;
}

const BOX = 'w-full min-h-11 lg:min-h-10 px-3 lg:px-2 py-2 text-sm text-nav-dark bg-white border rounded-lg placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:opacity-50 disabled:bg-gray-50';
const ICON_BUTTON = 'inline-flex h-11 w-11 lg:h-10 lg:w-10 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green';

/**
 * The maker on its own line (cut to fit, in full in the title), then "On Floor: 300 gal · Net: 120 gal" together, so a
 * long maker never cuts a figure off. The counts are in the product's own stock unit, never the line's editable unit size; no stock unit shows the number alone.
 */
export function ProductSubline({ product, stock }: { product: Product | undefined; stock: ProductStock | null }) {
  const maker = product?.manufacturer?.trim() ?? '';
  const unit = product?.inventory_unit?.trim();
  const count = (n: number) => `${n.toLocaleString()}${unit ? ` ${unit}` : ''}`;
  return (
    <>
      <p className="min-w-0 truncate text-xs text-secondary" title={maker}>{maker || 'No manufacturer'}</p>
      {stock && (
        <p className="text-xs text-secondary tabular-nums">
          {`On Floor: ${count(stock.onFloor)} · `}<span className={netColor(stock.net)}>{`Net: ${count(stock.net)}`}</span>
        </p>
      )}
    </>
  );
}

export function QuantityBox({ item, updateItem, describedBy }: { item: NewOrderLine; updateItem: NewOrderLinesProps['updateItem']; describedBy?: string }) {
  return (
    // Keeps what is typed: 0.05 stayed 5 when "0.0" showed as empty (Mason's QA, 2026-12-16).
    <NumberBox
      key={item.product_id ?? ''}
      id={`order-line-qty-${item._key}`}
      step="0.01"
      aria-label="Quantity"
      aria-describedby={describedBy}
      value={item.quantity || ''}
      onText={(text) => updateItem(item._key, 'quantity', parseFloat(text) || 0)}
      className={`${BOX} border-gray-300 tabular-nums`}
    />
  );
}

interface PriceBoxProps {
  item: NewOrderLine;
  tierPrice: number;
  priceLater: boolean;
  typePrice: NewOrderLinesProps['typePrice'];
  updateItemFields: NewOrderLinesProps['updateItemFields'];
  describedBy?: string;
}

/** The price box, its reset-to-tier button when edited, and the "Edited from tier" caption. */
export function PriceBox({ item, tierPrice, priceLater, typePrice, updateItemFields, describedBy }: PriceBoxProps) {
  const edited = item.price_override != null;
  const tier = formatUSD(tierPrice);
  return (
    <div className="min-w-0">
      {/* The box has the column to itself and no arrows, so a price such as 1234.56 shows in full at every width. */}
      <NumberBox
        key={item.product_id ?? ''}
        step="any"
        min={0}
        disabled={priceLater}
        value={item.price_per_unit || ''}
        onText={(text) => typePrice(item, text ? parseFloat(text) : 0)}
        aria-label="Price per unit"
        aria-describedby={describedBy}
        // A stated $0 tier price shows as 0.00, not as a missing price.
        placeholder="0.00"
        className={`${BOX} tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${edited ? 'border-amber-400 bg-amber-50' : 'border-gray-300'}`}
      />
      {edited && (
        <div className="flex items-center justify-between gap-1">
          <p className="min-w-0 text-xs text-amber-700">Edited from tier {tier}</p>
          <button
            type="button"
            onClick={() => updateItemFields(item._key, { price_override: null })}
            aria-label={`Reset ${item.product_name} to tier price ${tier}`}
            title="Reset to tier price"
            className={`${ICON_BUTTON} text-amber-600 hover:bg-amber-100 hover:text-amber-800`}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

/** A rush order's request carries no unit size and the database saves the product's own, so there the box only shows it (`item` holds it, or null when unknown). */
export function UnitSizeBox({ item, priceLater, updateItem }: { item: NewOrderLine; priceLater: boolean; updateItem: NewOrderLinesProps['updateItem'] }) {
  // Without a unit the quantity would be another amount (Mason, 30 Dec): emptying clears only what is shown. The line keeps
  // the unit it held when the box was entered, and the box shows it again when it is left.
  const before = useRef<string | null>(null);
  const [emptied, setEmptied] = useState(false);
  // Rush disables the box, and a disabled box is never left.
  if (emptied && priceLater) setEmptied(false);
  return (
    <Input
      aria-label="Unit size"
      value={emptied ? '' : item.unit_size || ''}
      onChange={(e) => {
        const blank = !e.target.value.trim();
        setEmptied(blank);
        updateItem(item._key, 'unit_size', blank ? before.current : e.target.value);
      }}
      onFocus={() => { before.current = item.unit_size; }}
      onBlur={() => setEmptied(false)}
      disabled={priceLater}
      title={priceLater ? "A rush order uses the product's own unit size." : undefined}
      placeholder={priceLater ? 'Own unit' : 'e.g., 2.5 gal'}
      className="h-11 lg:h-10 lg:px-2!"
    />
  );
}

/**
 * Display only: create_direct_order resolves cost from products.current_cost and discards what the payload carries,
 * so an editable box would show a profit the saved order will not have. Cost is admin-only (Mason, 2026-10-15).
 */
export function UnitCostBox({ item }: { item: NewOrderLine }) {
  return (
    <Input
      aria-label="Unit cost"
      type="number"
      step="0.01"
      value={item.unit_cost || ''}
      disabled
      readOnly
      title="Cost comes from the product catalog and cannot be edited here. Update the product to change it."
      // No arrows on a box nobody can type in: they cut the cost off in the table.
      className="h-11 lg:h-10 lg:px-2! tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
    />
  );
}

export function RemoveButton({ item, removeItem }: { item: NewOrderLine; removeItem: NewOrderLinesProps['removeItem'] }) {
  return (
    <button type="button" onClick={() => removeItem(item._key)} aria-label={`Remove ${item.product_name}`} title="Remove line"
      className={`${ICON_BUTTON} text-red-600 hover:bg-red-50`}>
      <Trash2 className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

export function ChangeProductButton({ item, n, onChangeProduct }: { item: NewOrderLine; n: number; onChangeProduct: (key: string) => void }) {
  return (
    <button type="button" id={`order-line-change-${item._key}`} onClick={() => onChangeProduct(item._key)} aria-label={`Change product on line ${n}: ${item.product_name}`}
      className="inline-flex min-h-11 min-w-11 lg:min-h-10 items-center whitespace-nowrap rounded-lg text-[13px] font-medium text-crx-green hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green">
      Change product
    </button>
  );
}

/** Early warning only: the database refuses this line on save (ORDER_PRICE_MISSING). */
export function TierWarning({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {text}
    </p>
  );
}
