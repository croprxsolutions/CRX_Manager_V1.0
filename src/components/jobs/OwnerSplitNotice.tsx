import { AlertTriangle } from 'lucide-react';
import { ownersCannotSplit } from '../../lib/stockUnitDefect';
import type { ProductForm } from '../../types';

/** The invoice would refuse the whole job over this line. A notice, not a block: the owners may still change. */
export default function OwnerSplitNotice({ editable, rowDefect, row, stockUnit, form, ownerAcres }: {
  editable: boolean;
  /** A line that cannot be saved already says why. */
  rowDefect?: string;
  row: { unit: string; quantity: string; price_per_unit_cents: string; customer_supplied: boolean };
  stockUnit?: string | null;
  form: ProductForm | null;
  ownerAcres: readonly number[];
}) {
  if (!editable || rowDefect || !ownersCannotSplit(row, stockUnit, form, ownerAcres)) return null;
  return (
    <div className="flex items-start gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
      <span>
        <strong>Too small to split between {ownerAcres.length} owners.</strong> Each owner needs an amount, and at least $0.01 when the line has a price, so the job cannot be invoiced with this line as it is. Enter a larger amount, take the line off, or bill one owner.
      </span>
    </div>
  );
}
