import { useState } from 'react';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { drawQuantity } from '../../lib/quoteBuilderView';
import { formatCents, formatUSD } from '../../lib/money';
import { bookedExtraAllowed, levelLeft, pickerTotals, priceMoved, rowAmounts, type DrawLevel, type DrawRow } from '../../lib/bookingDrawPicker';

export type { DrawRow } from '../../lib/bookingDrawPicker';

interface BookingDrawLinesProps {
  rows: DrawRow[];
  onChange: (rows: DrawRow[]) => void;
  /** Locked while the order is created: a later change would not be in it. */
  drawing: boolean;
  /** Phones get one stacked card per product instead of the table. */
  stacked: boolean;
  /** The quote's prices ended: a line whose price moved since cannot be ordered until the quote is re-sent. */
  expired: boolean;
}

const withUnit = (n: number, unit: string | null) => `${n}${unit ? ` ${unit}` : ''}`;
const levelLabel = (l: DrawLevel) => (l === 'firm' ? 'Firm' : l === 'maybe' ? 'Maybe' : 'Just quoting');

const GROUPS: { level: DrawLevel; hint: string }[] = [
  { level: 'firm', hint: 'The grower committed: ticked with what is left.' },
  { level: 'maybe', hint: 'Not committed yet: tick what they want now.' },
  { level: null, hint: 'Not booked: nothing is held for these. Tick one to add it at its quoted price.' },
];

/** The unit price the next unit is billed at: the first line in draw order with something left. */
const unitPrice = (row: DrawRow): number | null =>
  (row.lines.find((line) => Number(line.unitsLeft) > 0) ?? row.lines.at(-1))?.price ?? null;

/** The cells of one picker row and each group's header, shared by the table and the stacked list. */
function drawRowCells({ rows, onChange, drawing, stacked, expired }: BookingDrawLinesProps) {
 const patch = (productId: string, p: Partial<DrawRow>) =>
    onChange(rows.map((r) => (r.product_id === productId ? { ...r, ...p } : r)));
  const tick = (row: DrawRow, checked: boolean) =>
    patch(row.product_id, { checked, ...(checked && !(Number(row.qty) > 0) ? { qty: String(levelLeft(row)) } : {}) });
  // A positive or a mistyped quantity ticks the line, so a mistake blocks Create order until fixed or unticked (#4022).
  const typeQty = (row: DrawRow, qty: string) => patch(row.product_id, {
    qty, ...(Number(qty) > 0 || (qty.trim() !== '' && drawQuantity(qty) === null) ? { checked: true } : {}) });

  const extraChoice = (row: DrawRow) => {
    const a = rowAmounts(row);
    if (a.overUnits <= 0) return null;
    const at = (choice: 'today' | 'booked') => rowAmounts({ ...row, extraPrice: choice }).overCents;
    // No catalog price today is not a $0.00 price: only the booked price is offered (Sol r2 MED 14).
    // After the expiry date a booked price that is no longer today's is not offered for it: the extra was never booked.
    const choices = row.todayPrice == null ? (['booked'] as const)
      : bookedExtraAllowed(row, expired) ? (['today', 'booked'] as const) : (['today'] as const);
    return (
      <div className="text-xs text-secondary">
        <p>
          {withUnit(a.overUnits, row.unit)} over what is left. The extra goes on a separate order
          {' '}({row.todayPrice != null ? `${formatUSD(row.todayPrice)} today` : 'no catalog price today'}, {row.bookedPrice != null ? formatUSD(row.bookedPrice) : 'not set'} booked){row.todayPrice == null || bookedExtraAllowed(row, expired) ? '' : '. The booked price ended with the quote'} at:
        </p>
        <div className="mt-1 flex flex-wrap gap-4">
          {choices.map((choice) => (
            <label key={choice} className={`inline-flex items-center gap-1 text-nav-dark ${stacked ? 'min-h-11' : ''}`}>
              <input
                type="radio"
                name={`extra-price-${row.product_id}`}
                checked={row.extraPrice === choice}
                disabled={drawing}
                onChange={() => patch(row.product_id, { extraPrice: choice })}
              />
              {choice === 'today' ? "Today's price" : 'Booked price'}: {formatCents(at(choice))}
            </label>
          ))}
        </div>
      </div>
    );
  };

  const split = (row: DrawRow) => [row.firmLeft, row.maybeLeft, row.quotingLeft].filter((n) => n > 0).length > 1 && (
    <div className="mt-1 space-y-0.5">
      <div className="flex flex-wrap gap-1">
        {row.firmLeft > 0 && <Badge variant="success">Firm {withUnit(row.firmLeft, row.unit)}</Badge>}
        {row.maybeLeft > 0 && <Badge variant="warning">Maybe {withUnit(row.maybeLeft, row.unit)}</Badge>}
        {row.quotingLeft > 0 && <Badge variant="default">Just quoting {withUnit(row.quotingLeft, row.unit)}</Badge>}
      </div>
      <p className="text-xs text-secondary">
        Orders take {[row.firmLeft > 0 && 'Firm', row.maybeLeft > 0 && 'Maybe', row.quotingLeft > 0 && 'Just quoting']
          .filter(Boolean).map((name, i) => (i === 0 ? `${name} first` : name)).join(', then ')}.
      </p>
    </div>
  );

  const checkbox = (row: DrawRow) => (
    <input
      type="checkbox"
      className={stacked ? 'h-6 w-6' : 'h-4 w-4'}
      checked={row.checked}
      disabled={drawing || row.remaining <= 0}
      onChange={(e) => tick(row, e.target.checked)}
      aria-label={`Order ${row.product_name}`}
    />
  );

  const qtyInput = (row: DrawRow) => {
    const invalid = drawQuantity(row.qty) === null;
    return (
      <>
        <input
          type="text"
          inputMode="decimal"
          value={row.qty}
          disabled={drawing || row.remaining <= 0}
          onChange={(e) => typeQty(row, e.target.value)}
          aria-label={`Quantity to order for ${row.product_name}`}
          aria-invalid={invalid}
          aria-describedby={invalid ? `draw-error-${row.product_id}` : undefined}
          className={stacked
            ? 'min-h-12 w-24 rounded-lg border border-gray-300 px-3 text-right text-base disabled:bg-gray-50'
            : 'w-24 px-2 py-1 text-sm text-right border border-gray-200 rounded-lg disabled:bg-gray-50'}
        />
        {invalid && <span id={`draw-error-${row.product_id}`} className="block text-sm text-red-700">
          Enter zero or a positive quantity with at most 2 decimal places, or leave blank to skip.
        </span>}
      </>
    );
  };

  /** A quantity that takes lines at more than one price (Sol r3 LOW 16). */
  const mixedPrices = (row: DrawRow) => rowAmounts(row).parts.length > 1;

  const price = (row: DrawRow) => {
    const quoted = unitPrice(row);
    const { parts } = rowAmounts(row);
    return (
      <>
        {parts.length > 1
          // The total spans lines at different prices: each part at its own price, never one price beside it.
          ? parts.map((part, i) => <span key={i} className="block">{part.units} × {formatUSD(part.price)}</span>)
          : <span>{quoted != null ? formatUSD(quoted) : '—'}</span>}
        {expired && priceMoved(row) && row.todayPrice != null && (
          <span className="block text-xs text-red-700">Now {formatUSD(row.todayPrice)}: update and re-send the quote first</span>
        )}
      </>
    );
  };

  const total = (row: DrawRow) => {
    const a = rowAmounts(row);
    return (
      <>
        <span className="font-medium">{a.units > 0 ? formatCents(a.cents) : '—'}</span>
        {a.overCents > 0 && <span className="block text-xs text-secondary">+ {formatCents(a.overCents)} separate</span>}
      </>
    );
  };

  const groupHead = (level: DrawLevel, groupRows: DrawRow[], hint: string) => {
    const open = groupRows.filter((r) => r.remaining > 0);
    const allTicked = open.length > 0 && open.every((r) => r.checked);
    const ticked = pickerTotals(groupRows);
    return {
      title: <span className="font-semibold text-nav-dark">{levelLabel(level)} · {groupRows.length} {groupRows.length === 1 ? 'product' : 'products'}</span>,
      hint: <span className="text-xs text-secondary">{hint}</span>,
      sum: ticked.products > 0 ? <span className="text-sm text-secondary">Ticked {formatCents(ticked.cents)}</span> : null,
      bulk: open.length > 0 && (
        <Button variant="ghost" size="sm" disabled={drawing} className={stacked ? 'min-h-11' : ''}
          onClick={() => onChange(rows.map((r) => (open.includes(r) ? (allTicked ? { ...r, checked: false }
            : { ...r, checked: true, qty: Number(r.qty) > 0 ? r.qty : String(levelLeft(r)) }) : r)))}>
          {allTicked ? 'Untick all' : 'Tick all'}
        </Button>
      ),
    };
  };

  return { checkbox, qtyInput, price, mixedPrices, total, split, extraChoice, groupHead };
}

/**
 * The lines of the "Create order" picker (T1.2): one row per booked product, grouped by level.
 * Ticked lines go on the order; typing a quantity ticks the line.
 */
export default function BookingDrawLines(props: BookingDrawLinesProps) {
  const { rows, stacked } = props;
  // A ticked Just quoting line (kept from before a re-send) is on the order, so its group opens with it (Sol r2 MED 6).
  const [showQuoting, setShowQuoting] = useState(() => rows.some((r) => r.level === null && r.checked));
  const { checkbox, qtyInput, price, mixedPrices, total, split, extraChoice, groupHead } = drawRowCells(props);
  const quoting = rows.filter((r) => r.level === null);
  const groups = GROUPS
    .filter((g) => g.level !== null || showQuoting)
    .map((g) => ({ ...g, rows: rows.filter((r) => r.level === g.level) }))
    .filter((g) => g.rows.length > 0);
  const quotingToggle = quoting.length > 0 && (
    <Button variant="ghost" size="sm" disabled={props.drawing} className={stacked ? 'min-h-11' : ''} onClick={() => {
      // A hidden line is not on the order, so hiding them unticks them (Sol r1 MED 14).
      if (showQuoting) props.onChange(rows.map((r) => (r.level === null ? { ...r, checked: false } : r)));
      setShowQuoting(!showQuoting);
    }}>
      {showQuoting ? 'Hide' : 'Show'} just-quoting lines ({quoting.length})
    </Button>
  );

  if (stacked) {
    return (
      <div className="space-y-4">
        {groups.map((g) => {
          const h = groupHead(g.level, g.rows, g.hint);
          return (
            <section key={String(g.level)} aria-label={levelLabel(g.level)} className="space-y-2">
              <div className="flex items-center justify-between gap-2">{h.title}{h.bulk}</div>
              {h.hint}
              <ul className="space-y-3">
                {g.rows.map((row) => (
                  <li key={row.product_id} className="space-y-2 rounded-lg border border-gray-200 p-3">
                    <div className="flex items-start gap-3">
                      {checkbox(row)}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-medium text-nav-dark">{row.product_name}</p>
                          <div className="text-right">{total(row)}</div>
                        </div>
                        {split(row)}
                        <p className="text-sm text-secondary">
                          {withUnit(row.remaining, row.unit)} left of {row.booked} booked{row.drawn > 0 ? ` · ${row.drawn} ordered or on jobs` : ''}
                        </p>
                      </div>
                    </div>
                    <label className="flex flex-wrap items-center gap-2 text-sm text-secondary">
                      Order now {qtyInput(row)} {row.unit} {mixedPrices(row) ? <span>{price(row)}</span> : <>× {price(row)}</>}
                    </label>
                    {extraChoice(row)}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {quotingToggle}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-secondary border-b">
            <th className="py-2 pr-2">Order</th>
            <th className="py-2 pr-2">Product</th>
            <th className="py-2 pr-2 text-right">Booked</th>
            <th className="py-2 pr-2 text-right">Ordered or on jobs</th>
            <th className="py-2 pr-2 text-right">Left</th>
            <th className="py-2 pr-2 text-right">Order now</th>
            <th className="py-2 pr-2 text-right">Unit price</th>
            <th className="py-2 text-right">Line total</th>
          </tr>
        </thead>
        {groups.map((g) => {
          const h = groupHead(g.level, g.rows, g.hint);
          return (
            <tbody key={String(g.level)} aria-label={levelLabel(g.level)}>
              <tr className="bg-gray-50">
                <td colSpan={6} className="py-2 pr-2">{h.title} <span className="ml-2">{h.hint}</span></td>
                <td colSpan={2} className="py-2 text-right"><span className="inline-flex items-center gap-2">{h.sum}{h.bulk}</span></td>
              </tr>
              {g.rows.map((row) => {
                const choice = extraChoice(row);
                return [
                  <tr key={row.product_id} className={choice ? '' : 'border-b'}>
                    <td className="py-2 pr-2">{checkbox(row)}</td>
                    <td className="py-2 pr-2">{row.product_name}{split(row)}</td>
                    <td className="py-2 pr-2 text-right">{row.booked}</td>
                    <td className="py-2 pr-2 text-right">{row.drawn}</td>
                    <td className="py-2 pr-2 text-right font-medium">{row.remaining}</td>
                    <td className="py-2 pr-2 text-right">
                      <span className="inline-flex items-center gap-1">{qtyInput(row)}{row.unit && <span className="text-xs text-secondary">{row.unit}</span>}</span>
                    </td>
                    <td className="py-2 pr-2 text-right">{price(row)}</td>
                    <td className="py-2 text-right">{total(row)}</td>
                  </tr>,
                  choice && <tr key={`${row.product_id}-extra`} className="border-b"><td /><td colSpan={7} className="pb-2">{choice}</td></tr>,
                ];
              })}
            </tbody>
          );
        })}
      </table>
      {quotingToggle}
    </div>
  );
}

/** The picker's footer summary: this order, a separate order for amounts over the booking, and the total. */
export function BookingDrawTotals({ rows }: { rows: DrawRow[] }) {
  const t = pickerTotals(rows);
  // Products, as the picker lists them: one product can be several order lines (Sol r2 LOW 21).
  const products = (n: number) => `${n} ${n === 1 ? 'product' : 'products'}`;
  return (
    <div className="text-sm text-nav-dark" aria-live="polite">
      {t.separateProducts > 0 ? (
        <p>
          This order · {products(t.products)} <strong>{formatCents(t.cents)}</strong>
          {' '}· Separate order (over the booking) <strong>{formatCents(t.separateCents)}</strong>
          {' '}· Total <strong>{formatCents(t.cents + t.separateCents)}</strong>
        </p>
      ) : (
        <p>Order total · {products(t.products)} <strong>{formatCents(t.cents)}</strong></p>
      )}
      {t.maybeProducts > 0 && <p className="text-xs text-secondary">Includes Maybe on {products(t.maybeProducts)}</p>}
    </div>
  );
}
