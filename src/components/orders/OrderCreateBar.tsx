import type { ReactNode } from 'react';
import { Save } from 'lucide-react';
import Button from '../ui/Button';

interface OrderCreateBarProps {
  /** The order's running total in dollars, or null when this person does not see prices. */
  totalDollars: number | null;
  /** A rush order is priced later, so it has no total yet. */
  priceLater: boolean;
  saving: boolean;
  onCreate: () => void;
  /** An unconfirmed create is waiting (#2826): Create is off and "Finish previous order" finishes that order instead. */
  pendingPrevious?: boolean;
  onFinishPrevious?: () => void;
  /** 'bottom' is the phone bar stuck above the bottom navigation; 'inline' sits in the sticky desktop header. */
  placement: 'inline' | 'bottom';
  /** T1.4: "2 prices differ from the quote; you can still save". */
  quoteNote?: string;
  /** T1.6: "Order total · 6 products" (the lines that will be sent); left out when not passed. */
  productCount?: number;
  /** T1.6: picked lines with no quantity, which the request leaves out: "· 1 without a quantity will not be ordered". */
  unorderedCount?: number;
  /** T1.6: "1 line was opened on a booking: remove it if you ordered it there." */
  openedNote?: string;
  /** T1.6: the order's profit, for an admin; left out when not passed. */
  profitDollars?: number;
}

const fmtUsd = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(n);

function ProductCount({ count, unordered = 0 }: { count?: number; unordered?: number }) {
  if (count === undefined) return null;
  const left = unordered > 0 ? ` · ${unordered} without a quantity will not be ordered` : '';
  return <span>{` · ${count} ${count === 1 ? 'product' : 'products'}${left}`}</span>;
}

function Profit({ dollars, placement }: { dollars?: number; placement: OrderCreateBarProps['placement'] }) {
  if (dollars === undefined) return null;
  return (
    <div className={`flex flex-col ${placement === 'bottom' ? 'shrink-0' : 'items-end'}`}>
      <span className="text-xs text-secondary">Profit</span>
      <span className={`font-mono text-sm font-semibold leading-tight tabular-nums ${dollars >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{fmtUsd(dollars)}</span>
    </div>
  );
}

const BOTTOM_BAR = 'sticky bottom-[calc(2.75rem+1px+env(safe-area-inset-bottom))] z-20 -mx-4 flex gap-3 border-t border-gray-200 bg-white px-4 pb-3.5 pt-2.5 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]';

// Phone: sticky above MobileBottomNav (min-h-11 + 1px border + safe area); -mx-4 undoes AppLayout main p-4.
// It sits in the page flow, so it never covers the last content. Same bar as the Quote Builder's.
// T1.6: with a profit it stacks as drawn (figures, then buttons), so nothing crowds a 360 px screen.
// A long summary line stacks the same way, so it never sits beside Create.
function BottomBar({ total, profit, button, stack }: { total: ReactNode; profit: ReactNode; button: ReactNode; stack: boolean }) {
  if (profit || stack) {
    return (
      <div data-testid="order-bottom-bar" className={`${BOTTOM_BAR} flex-col`}>
        <div data-testid="order-bar-figures" className="flex items-start justify-between gap-3">{total}{profit}</div>
        <div className="flex items-center gap-3">{button}</div>
      </div>
    );
  }
  return (
    <div data-testid="order-bottom-bar" className={`${BOTTOM_BAR} items-center`}>
      {total}
      {button}
    </div>
  );
}

/**
 * New Order's running total beside its Create Order button, kept on screen like the Quote
 * Builder's bars. Display only: the total is the page's own computed value.
 */
/** The total column: "Order total · N products", the total, and the quote and opened-booking lines. */
function summary({ totalDollars, priceLater, placement, quoteNote, productCount, unorderedCount, openedNote }: OrderCreateBarProps): ReactNode {
  const opened = openedNote && <span className="text-xs font-medium text-amber-800">{openedNote}</span>;
  const column = `flex flex-col ${placement === 'bottom' ? 'min-w-0 flex-1' : 'items-end'}`;
  // Field staff see no total, but the opened-booking line still shows.
  if (totalDollars === null) return opened ? <div className={column} aria-live="polite">{opened}</div> : null;
  return (
    <div className={column} aria-live="polite">
      <span className="text-xs text-secondary"><span>Order total</span><ProductCount count={productCount} unordered={unorderedCount} /></span>
      <span className="font-mono text-lg font-semibold leading-tight text-nav-dark tabular-nums">
        {priceLater ? 'Priced later' : fmtUsd(totalDollars)}
      </span>
      {quoteNote && <span className="text-xs text-amber-800">{quoteNote}</span>}
      {opened}
    </div>
  );
}

export default function OrderCreateBar(props: OrderCreateBarProps) {
  const { totalDollars, priceLater, saving, onCreate, pendingPrevious = false, onFinishPrevious, placement, unorderedCount, openedNote, profitDollars } = props;
  const total = summary(props);
  const profit = totalDollars === null || priceLater || profitDollars === undefined ? null : <Profit dollars={profitDollars} placement={placement} />;
  const button = (
    <>
      {pendingPrevious && (
        <Button
          onClick={onFinishPrevious}
          disabled={saving}
          className={placement === 'bottom' ? 'min-h-11 flex-1' : 'min-h-10'}
        >
          {saving ? 'Finishing...' : 'Finish previous order'}
        </Button>
      )}
      <Button
        variant={pendingPrevious ? 'secondary' : 'primary'}
        onClick={onCreate}
        disabled={saving || pendingPrevious}
        icon={<Save className="w-4 h-4" />}
        className={placement === 'bottom' ? `min-h-11 ${total && !pendingPrevious ? 'flex-[1.4]' : 'flex-1'}` : 'min-h-10'}
      >
        {saving && !pendingPrevious ? 'Creating...' : 'Create Order'}
      </Button>
    </>
  );

  if (placement === 'bottom') {
    // Phone: sticky above MobileBottomNav (min-h-11 + 1px border + safe area); -mx-4 undoes AppLayout main p-4.
    // It sits in the page flow, so it never covers the last content. Same bar as the Quote Builder's.
    return <BottomBar total={total} profit={profit} button={button} stack={!!openedNote || (unorderedCount ?? 0) > 0} />;
  }
  return (
    <div className="flex items-center gap-4">
      {total}
      {profit}
      {button}
    </div>
  );
}
