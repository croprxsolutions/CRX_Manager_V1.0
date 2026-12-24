import type { ReactNode } from 'react';
import { formatUSD } from '../../lib/money';
import {
  NoteButton, NotesBox, PriceBox, ProductSubline, QuantityBox, RemoveButton, TierWarning, UnitCostBox, UnitSizeBox,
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
      <UnitSizeBox item={item} updateItem={p.updateItem} label="Unit size" />
      {prices && (
        <Field label="Price per unit">
          <PriceBox item={item} tierPrice={p.tierPriceFor(item)} priceLater={p.priceLater} typePrice={p.typePrice} updateItemFields={p.updateItemFields} describedBy={notice?.id} />
        </Field>
      )}
      {prices && p.isAdmin && <UnitCostBox item={item} label="Unit cost" />}
    </div>
  );
}

function LineCard({ item, n, notesOpen, onOpenNotes, ...p }: NewOrderLinesProps & { item: NewOrderLine; n: number; notesOpen: boolean; onOpenNotes: (key: string) => void }) {
  const notice = p.noticeFor(item);
  return (
    <article aria-label={`Line ${n}: ${item.product_name}`} className="min-w-0 space-y-3 rounded-lg border border-gray-200 p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-semibold text-nav-dark">{n}. {item.product_name}</h3>
          <ProductSubline item={item} product={p.productFor(item.product_id)} stock={p.stockFor(item.product_id)} />
        </div>
        <RemoveButton item={item} removeItem={p.removeItem} />
      </div>
      <Fields {...p} item={item} />
      <TierWarning text={p.tierWarningFor(item)} />
      {notice && <div id={notice.id}>{notice.node}</div>}
      {!p.priceLater && (notesOpen ? <NotesBox item={item} updateItem={p.updateItem} /> : <NoteButton item={item} onOpen={onOpenNotes} />)}
      {!p.isFieldStaff && (
        <p className="text-sm font-medium text-nav-dark tabular-nums">
          Total {formatUSD(item.total_price)}{p.isAdmin && ` · Profit ${formatUSD(item.profit)}`}
        </p>
      )}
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
