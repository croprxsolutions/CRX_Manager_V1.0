import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { JobStatus, Product, ProductForm } from '../../types';
import { pricingTierOf } from '../../lib/customerReprice';
import { centsTextFromDollars, dollarsTextFromCents, offCatalogPrice } from '../../lib/jobPriceEntry';
import { formatExactCents } from '../../lib/money';
import { MONEY_PRECISION_MESSAGE } from '../../lib/parseCents';

interface Props {
  id: string;
  /** "Cost" or "Price": the label adds the line's unit. */
  label: string;
  unit: string;
  centsText: string;
  /** The text the page could not read as dollars. It stays in the box until it is fixed. */
  unreadable?: string;
  /** Shown in place of an amount, for example "Calculated on save". */
  placeholder?: string;
  /** A line under the box. It stays when the box is locked: what the amount means does not change. */
  hint?: string;
  disabled: boolean;
  onType: (text: string) => void;
}

/** A dollar box over whole cents. The line's cents always win: what was typed shows only while it means the same amount. */
export function JobChemicalPriceBox({ id, label, unit, centsText, unreadable, placeholder, hint, disabled, onType }: Props) {
  const [typed, setTyped] = useState<string | null>(null);
  const amount = typed !== null && centsTextFromDollars(typed) === centsText ? typed : dollarsTextFromCents(centsText);
  const invalid = unreadable !== undefined;
  return (
    <>
      <label htmlFor={id} className="block text-xs font-medium text-secondary mb-1">{label} $/{unit.trim() || 'unit'}</label>
      {/* A text box: a number box hides "12e" or a pasted "(27)" from the page, which would read it as blank or 27. */}
      <input id={id} type="text" inputMode="decimal" autoComplete="off"
        value={unreadable ?? (placeholder ? '' : amount)} placeholder={placeholder}
        onChange={(e) => { setTyped(e.target.value); onType(e.target.value); }}
        onBlur={() => setTyped(null)}
        disabled={disabled} aria-invalid={invalid} aria-describedby={invalid ? `${id}-problem` : undefined}
        className={`w-full px-2 py-1.5 text-sm border rounded-lg disabled:bg-gray-50 ${invalid ? 'border-red-400' : 'border-gray-200'}`} />
      {hint && <p className="mt-1 text-xs text-secondary">{hint}</p>}
      {invalid && <p id={`${id}-problem`} className="mt-1 text-xs text-red-700">{MONEY_PRECISION_MESSAGE}</p>}
    </>
  );
}

/** For everyone who sees prices, while the price can still be changed. It never blocks a save. */
export function JobChemicalPriceNotice({ seesPrices, status, row, product, form, tier }: {
  seesPrices: boolean;
  status: JobStatus;
  row: { unit: string; price_per_unit_cents: string; customer_supplied: boolean };
  product: Product | undefined;
  form: ProductForm | null;
  /** The customer's tier. Nothing is said until it is known: another tier's price could make a right price look wrong. */
  tier: unknown;
}) {
  const open = seesPrices && (status === 'scheduled' || status === 'in_progress');
  const knownTier = pricingTierOf(tier);
  const notice = open && knownTier ? offCatalogPrice(row, product, form, knownTier) : null;
  if (!notice) return null;
  return (
    <div role="status" className="flex items-start gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
      <span>
        <strong>Check this price.</strong> {formatExactCents(BigInt(row.price_per_unit_cents))}/{row.unit} is 10 or more times{' '}
        {notice.side} the catalog price of {formatExactCents(BigInt(notice.catalogCents))}/{notice.stockUnit}. Prices are in dollars.
      </span>
    </div>
  );
}
