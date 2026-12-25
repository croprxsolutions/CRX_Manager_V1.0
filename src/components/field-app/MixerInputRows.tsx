import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import SearchableSelect from '../ui/SearchableSelect';
import MixerField from './MixerField';
import { amountBoxId, changeProduct, placeLabel, productLabel, unplannedInput, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

interface MixerInputRowsProps {
  rows: DraftInput[];
  onChange: (rows: DraftInput[]) => void;
  products: Choice[];
  /** Products of these rows that the list no longer has. Only a row that has or had one may pick it. */
  unlisted?: Choice[];
  warehouses: Choice[];
  jobLabel: (jobId: string | null) => string;
  disabled?: boolean;
  /** Off in a correction, which has its own buttons for a product that was left off. */
  allowAdd?: boolean;
  /** What a row added as "not planned" may pick. */
  unplannedProducts?: Choice[];
  /** Puts a row with a newly picked product on the tank. False when the mixer is asked first, so the row is as it was. */
  onPick?: (row: DraftInput) => boolean;
}

/** The tank contents: one row per product, with amount, unit and the warehouse it came from. */
export default function MixerInputRows({ rows, onChange, products, unlisted = [], warehouses, jobLabel, disabled, allowAdd = true, unplannedProducts = [], onPick }: MixerInputRowsProps) {
  const label = (product: Choice) => productLabel(product.id, product.name, products);
  const choicesFor = (row: DraftInput) => {
    const own = [row.product_id, row.planned_product_id, row.saved?.product_id];
    return [...unlisted.filter((p) => own.includes(p.id)), ...(row.added === 'unplanned' ? unplannedProducts : products)];
  };
  const warehousesFor = (row: DraftInput) => {
    const options = warehouses.map((w) => ({ value: w.id, label: w.name }));
    const { saved } = row;
    const closed = saved && !warehouses.some((w) => w.id === saved.warehouse_id) && placeLabel({ ...row, warehouse_id: saved.warehouse_id }, warehouses);
    return closed ? [{ value: saved.warehouse_id, label: closed }, ...options] : options;
  };
  // A pick the mixer is asked about is not on the row yet, so its box starts over with what the row has.
  const [asked, setAsked] = useState(0);
  const update = (key: string, patch: (row: DraftInput) => DraftInput) =>
    onChange(rows.map((row) => (row.key === key ? patch(row) : row)));

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
        {rows.map((row, index) => {
          const flagged = row.substitute_for != null || (row.job_chemical_id == null && row.job_id == null);
          return (
            <li key={row.key} className={`space-y-3 p-4 ${flagged ? 'border-l-4 border-amber-500 bg-amber-50' : ''}`}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600">
                <span>
                  {row.job_id ? jobLabel(row.job_id) : 'Not on the plan'}
                  {row.source_label ? ` · Source: ${row.source_label}` : ' · CRX stock'}
                </span>
                {flagged && (
                  <span className="text-amber-800">
                    {row.substitute_for ? 'Substitute: the office prices it' : 'Added product: not on the plan'}
                  </span>
                )}
              </div>
              {row.added === 'unplanned' && (
                <p className="text-sm text-gray-600">A planned product is not in this list: tap its button below. If a substitute was logged for it, change that row instead.</p>
              )}
              {/* Upright tablet: product on its own line so long names show; landscape: one line per product. 44px taps at every width. */}
              <div className="grid gap-3 [&_:is(button,input)]:min-h-11 md:grid-cols-[7rem_6rem_minmax(0,1fr)_auto] md:items-end lg:grid-cols-[minmax(0,3fr)_7rem_6rem_minmax(0,2fr)_auto]">
                {row.added === 'planned' ? (
                  <div className="md:col-span-4 lg:col-span-1">
                    <span className="block text-sm font-medium text-secondary">Product</span>
                    <p className="flex min-h-11 items-center font-medium">{productLabel(row.product_id, row.product_name, products)}</p>
                  </div>
                ) : <div
                  className="md:col-span-4 lg:col-span-1"
                  onBlur={(event) => {
                    // A name typed but never picked from the list would snap back to the old product and be saved as
                    // it (Sol r5 HIGH 2): clear it instead, so Save asks for a pick.
                    const typed = (event.target as HTMLInputElement).value.trim();
                    const has = choicesFor(row).find((p) => p.id === row.product_id);
                    const current = has ? label(has) : row.product_name;
                    if (typed && typed !== current) update(row.key, (r) => ({ ...r, product_id: '', product_name: '' }));
                  }}
                >
                  <SearchableSelect
                    key={asked}
                    id={`mixer-product-${index}`}
                    label="Product"
                    options={choicesFor(row).map((p) => ({ value: p.id, label: label(p) }))}
                    value={row.product_id}
                    onChange={(id) => {
                      const product = choicesFor(row).find((p) => p.id === id);
                      // A cleared product is really cleared, so it can never be sent and take stock (Sol r4 HIGH 2).
                      if (!product || !onPick || product.id === row.product_id) update(row.key, (r) => (product ? changeProduct(r, product) : { ...r, product_id: '', product_name: '' }));
                      else if (!onPick(changeProduct(row, product))) setAsked((n) => n + 1);
                    }}
                    disabled={disabled}
                  />
                </div>}
                <MixerField id={amountBoxId(row.key)} label="Tank amount" numeric value={row.amount} disabled={disabled}
                  onChange={(amount) => update(row.key, (r) => ({ ...r, amount }))} />
                <MixerField label="Unit" placeholder="gal" value={row.unit} disabled={disabled}
                  onChange={(unit) => update(row.key, (r) => ({ ...r, unit }))} />
                <Dropdown
                  label="Warehouse"
                  value={row.warehouse_id || null}
                  onChange={(id) => update(row.key, (r) => ({ ...r, warehouse_id: id }))}
                  options={warehousesFor(row)}
                  placeholder="Pick a warehouse"
                  disabled={disabled}
                  noHelperRow
                />
                <Button
                  variant="ghost"
                  size="lg"
                  aria-label={`Remove ${row.product_name || 'this product'}`}
                  icon={<Trash2 className="h-5 w-5" />}
                  onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
                  disabled={disabled}
                >
                  <span className="md:sr-only">Remove</span>
                </Button>
              </div>
              {row.plan_hint && <p className="text-sm tabular-nums text-gray-600">{row.plan_hint}</p>}
            </li>
          );
        })}
      </ul>
      {allowAdd && (
        <Button variant="secondary" size="lg" icon={<Plus className="h-5 w-5" />} onClick={() => onChange([...rows, unplannedInput(warehouses)])} disabled={disabled}>
          Add a product
        </Button>
      )}
    </div>
  );
}
