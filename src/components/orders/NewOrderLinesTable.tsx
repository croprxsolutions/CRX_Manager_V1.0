import { Fragment } from 'react';
import { formatUSD } from '../../lib/money';
import { ProductOptionDetails } from '../products/ProductOptionPresentation';
import {
  LineActions, NotesBox, PriceBox, ProductSubline, QuantityBox, RemoveButton, TierWarning, UnitCostBox, UnitSizeBox,
  type NewOrderLine, type NewOrderLinesProps,
} from './NewOrderLineParts';
import { useOpenNotes } from './useOpenNotes';

const TH = 'px-1.5 py-2 text-left text-xs font-medium uppercase tracking-wider text-secondary';
const TD = 'px-1.5 py-2 align-top';
// Fixed columns (628 px); Product takes the rest, at least 200 px, which fits the 830 px card at 1024. With less room
// (the wide sidebar open) the table scrolls in its card, never the page.
const WIDTH: Record<string, string> = { '#': 'w-7', Qty: 'w-19', 'Unit size': 'w-23', 'Price per unit': 'w-31', 'Unit cost': 'w-19', Total: 'w-23', Profit: 'w-23' };

function columns({ isAdmin, isFieldStaff }: NewOrderLinesProps) {
  const prices = !isFieldStaff;
  return [
    '#', 'Product', 'Qty', 'Unit size',
    ...(prices ? ['Price per unit'] : []),
    ...(prices && isAdmin ? ['Unit cost'] : []),
    ...(prices ? ['Total'] : []),
    ...(prices && isAdmin ? ['Profit'] : []),
  ];
}

interface RowProps extends NewOrderLinesProps {
  item: NewOrderLine;
  n: number;
  notesOpen: boolean;
  onOpenNotes: (key: string) => void;
}

function LineRow({ item, n, notesOpen, onOpenNotes, ...p }: RowProps) {
  const notice = p.noticeFor(item);
  const prices = !p.isFieldStaff;
  return (
    <tr className="border-t border-gray-100">
      <td className={`${TD} pt-4 text-sm text-secondary tabular-nums`}>{n}</td>
      <td className={`${TD} min-w-0`}>
        <p className="truncate text-sm font-medium text-nav-dark" title={item.product_name}>{item.product_name}</p>
        <ProductSubline product={p.productFor(item.product_id)} stock={p.stockFor(item.product_id)} />
        <LineActions item={item} n={n} onChangeProduct={p.onChangeProduct} onOpenNotes={p.priceLater || notesOpen ? null : onOpenNotes} />
      </td>
      <td className={TD}><QuantityBox item={item} updateItem={p.updateItem} describedBy={notice?.id} /></td>
      <td className={TD}><UnitSizeBox item={item} updateItem={p.updateItem} /></td>
      {prices && (
        <td className={TD}>
          <PriceBox item={item} tierPrice={p.tierPriceFor(item)} priceLater={p.priceLater} typePrice={p.typePrice} updateItemFields={p.updateItemFields} describedBy={notice?.id} />
        </td>
      )}
      {prices && p.isAdmin && <td className={TD}><UnitCostBox item={item} /></td>}
      {prices && <td className={`${TD} pt-4 text-right font-mono text-sm tabular-nums`}>{formatUSD(item.total_price)}</td>}
      {prices && p.isAdmin && (
        <td className={`${TD} pt-4 text-right font-mono text-sm tabular-nums ${item.profit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{formatUSD(item.profit)}</td>
      )}
      <td className={`${TD} text-right`}><RemoveButton item={item} removeItem={p.removeItem} /></td>
    </tr>
  );
}

/** The full-width row under a line: the package details (four deep in the narrow Product column), the tier warning, the booking or quote notice and the notes box. */
function BelowRow({ item, span, notesOpen, ...p }: NewOrderLinesProps & { item: NewOrderLine; span: number; notesOpen: boolean }) {
  const notice = p.noticeFor(item);
  const product = p.productFor(item.product_id);
  const notes = notesOpen && !p.priceLater;
  return (
    <tr>
      <td />
      <td colSpan={span - 1} className="space-y-2 px-1.5 pb-3">
        {product && <ProductOptionDetails product={product} />}
        <TierWarning text={p.tierWarningFor(item)} />
        {notice && <div id={notice.id}>{notice.node}</div>}
        {notes && <NotesBox item={item} updateItem={p.updateItem} />}
      </td>
    </tr>
  );
}

/** T1.6, 1024 px and up: the lines as a table with the quote page's columns. */
export default function NewOrderLinesTable(props: NewOrderLinesProps) {
  const notes = useOpenNotes();
  const heads = columns(props);
  return (
    <div className="overflow-x-auto">
    <table className="w-full min-w-[828px] table-fixed">
      <thead>
        <tr>
          {heads.map((h) => (
            <th key={h} scope="col" className={`${TH} ${WIDTH[h] ?? ''} ${h === 'Total' || h === 'Profit' ? 'text-right' : ''}`}>{h}</th>
          ))}
          <th scope="col" className="w-13"><span className="sr-only">Remove</span></th>
        </tr>
      </thead>
      <tbody>
        {props.items.map((item, i) => (
          <Fragment key={item._key}>
            <LineRow {...props} item={item} n={i + 1} notesOpen={notes.isOpen(item)} onOpenNotes={notes.open} />
            <BelowRow {...props} item={item} span={heads.length + 1} notesOpen={notes.isOpen(item)} />
          </Fragment>
        ))}
      </tbody>
    </table>
    </div>
  );
}
