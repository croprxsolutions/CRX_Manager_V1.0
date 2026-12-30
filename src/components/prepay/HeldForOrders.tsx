/**
 * T1.3 order deposits: prepay an order holds is still the customer's money, but it is not there to spend on anything
 * else. One line saying how much is held and for which orders (get_order_deposits_held: one row per order).
 * Until that is known (still checking, or the check failed) the line says so, with Retry, and the screen showing it
 * calls none of the balance available.
 */
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import Button from '../ui/Button';
import { formatCents as fmt } from '../../lib/money';
import { orderDepositsHeldCents, type OrderDepositsHeld } from '../../lib/orderDeposits';

/** `lead` replaces "Held for orders: $X" (it is given the held total), before the order list. */
export default function HeldForOrders({ held, onRetry, lead, children }: {
  held: OrderDepositsHeld; onRetry: () => void; lead?: (heldText: ReactNode) => ReactNode; children?: ReactNode;
}) {
  if (held === 'checking') return <p role="status" className="text-xs text-secondary">Checking what is held for orders…</p>;
  if (held === 'failed') {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-amber-800">
        Could not check what is held for orders.
        <Button variant="secondary" size="sm" onClick={onRetry}>Retry</Button>
      </p>
    );
  }
  if (held.length === 0) return null;
  return (
    <p className="text-xs text-secondary">
      {(lead ?? ((t) => <>Held for orders: {t}</>))(<span className="tabular-nums">{fmt(orderDepositsHeldCents(held))}</span>)}{' ('}
      {held.map((row, i) => (
        <Fragment key={row.order_id}>
          {i > 0 && ', '}<Link to={`/orders/${row.order_id}`} className="font-medium text-crx-green hover:underline">{row.order_number}</Link>
        </Fragment>
      ))}
      ){children}
    </p>
  );
}
