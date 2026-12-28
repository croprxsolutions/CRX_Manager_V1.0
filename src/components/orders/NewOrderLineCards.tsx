import type { ReactNode } from 'react';
import { formatUSD } from '../../lib/money';
import { ProductOptionDetails } from '../products/ProductOptionPresentation';
import {
  LineActions, NotesBox, PriceBox, ProductSubline, QuantityBox, RemoveButton, TierWarning, UnitCostBox, UnitSizeBox,
  type NewOrderLine, type NewOrderLinesProps,
} from './NewOrderLineParts';
import { useOpenNotes } from './useOpenNotes';

const LABEL = 'block text-xs font-medium text-secondary mb-1';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className={LABEL}>{label}</span>
      {children}
    </label>
  );
}

function Fields({ item, ...p }: NewOrderLinesProps & { item: NewOrderLine }) {
  const notice = p.noticeFor(item);
  const prices = !p.isFieldStaff;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Field label="Quantity"><QuantityBox item={item} updateItem={p.updateItem} describedBy={notice?.id} /></Field>
      <Field label="Unit size"><UnitSizeBox item={item} updateItem={p.updateItem} /></Field>
      {prices && (
        <Field label="Price per unit">
          <PriceBox item={item} tierPrice={p.tierPriceFor(item)} priceLater={p.priceLater} typePrice={p.typePrice} updateItemFields={p.updateItemFields} describedBy={notice?.id} />
        </Field>
      )}
      {prices && p.isAdmin && <Field label="Unit cost"><UnitCostBox item={item} /></Field>}
    </div>
  );
}

function CardTotals({ item, isAdmin }: { item: NewOrderLine; isAdmin: boolean }) {
  return (
    <p className="ml-auto text-sm text-secondary tabular-nums">
      Total <strong className="font-semibold text-nav-dark">{formatUSD(item.total_price)}</strong>
      {isAdmin && <> · Profit <strong className={`font-semibold ${item.profit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{formatUSD(item.profit)}</strong></>}
    </p>
  );
}

function LineCard({ item, n, notesOpen, onOpenNotes, ...p }: NewOrderLinesProps & { item: NewOrderLine; n: number; notesOpen: boolean; onOpenNotes: (key: string) => void }) {
  const notice = p.noticeFor(item);
  const product = p.productFor(item.product_id);
  return (
    <article aria-label={`Line ${n}: ${item.product_name}`} className="min-w-0 space-y-3 rounded-lg border border-gray-200 p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-semibold text-nav-dark">{n}. {item.product_name}</h3>
          <ProductSubline product={product} stock={p.stockFor(item.product_id)} />
          {product && <ProductOptionDetails product={product} />}
        </div>
        <RemoveButton item={item} removeItem={p.removeItem} />
      </div>
      <Fields {...p} item={item} />
      <TierWarning text={p.tierWarningFor(item)} />
      {notice && <div id={notice.id}>{notice.node}</div>}
      {!p.priceLater && notesOpen && <NotesBox item={item} updateItem={p.updateItem} />}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <LineActions item={item} n={n} onChangeProduct={p.onChangeProduct} onOpenNotes={p.priceLater || notesOpen ? null : onOpenNotes} />
        {!p.isFieldStaff && <CardTotals item={item} isAdmin={p.isAdmin} />}
      </div>
    </article>
  );
}

/** T1.6, below 1024 px: the same fields as cards, four across from 768 px, two on phones. */
export default function NewOrderLineCards(props: NewOrderLinesProps) {
  const notes = useOpenNotes();
  return (
    <div className="space-y-3">
      {props.items.map((item, i) => (
        <LineCard key={item._key} {...props} item={item} n={i + 1} notesOpen={notes.isOpen(item)} onOpenNotes={notes.open} />
      ))}
    </div>
  );
}
