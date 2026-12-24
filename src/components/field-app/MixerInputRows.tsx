import { Plus, Trash2 } from 'lucide-react';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import SearchableSelect from '../ui/SearchableSelect';
import MixerField from './MixerField';
import { changeProduct, unplannedInput, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

interface MixerInputRowsProps {
  rows: DraftInput[];
  onChange: (rows: DraftInput[]) => void;
  products: Choice[];
  warehouses: Choice[];
  jobLabel: (jobId: string | null) => string;
  disabled?: boolean;
  /** Off in a correction, which has its own buttons for a product that was left off. */
  allowAdd?: boolean;
  /** What a row added as "not planned" may pick, besides the product it has. */
  unplannedProducts?: Choice[];
}

/** The tank contents: one row per product, with amount, unit and the warehouse it came from. */
export default function MixerInputRows({ rows, onChange, products, warehouses, jobLabel, disabled, allowAdd = true, unplannedProducts = [] }: MixerInputRowsProps) {
  const productOptions = products.map((p) => ({ value: p.id, label: p.name }));
  const optionsFor = (row: DraftInput) => (row.added === 'unplanned'
    ? [...products.filter((p) => p.id === row.product_id), ...unplannedProducts].map((p) => ({ value: p.id, label: p.name })) : productOptions);
  const warehouseOptions = warehouses.map((w) => ({ value: w.id, label: w.name }));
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
                <p className="text-sm text-gray-600">Not in the list? A planned product has its own button below. Already on the tank: change its amount.</p>
              )}
              {/* Upright tablet: product on its own line so long names show; landscape: one line per product. 44px taps at every width. */}
              <div className="grid gap-3 [&_:is(button,input)]:min-h-11 md:grid-cols-[7rem_6rem_minmax(0,1fr)_auto] md:items-end lg:grid-cols-[minmax(0,3fr)_7rem_6rem_minmax(0,2fr)_auto]">
                {row.added === 'planned' ? (
                  <div className="md:col-span-4 lg:col-span-1">
                    <span className="block text-sm font-medium text-secondary">Product</span>
                    <p className="flex min-h-11 items-center font-medium">{row.product_name}</p>
                  </div>
                ) : <div
                  className="md:col-span-4 lg:col-span-1"
                  onBlur={(event) => {
                    // A name typed but never picked from the list would snap back to the old product and be saved as
                    // it (Sol r5 HIGH 2): clear it instead, so Save asks for a pick.
                    const typed = (event.target as HTMLInputElement).value.trim();
                    const current = products.find((p) => p.id === row.product_id)?.name ?? row.product_name;
                    if (typed && typed !== current) update(row.key, (r) => ({ ...r, product_id: '', product_name: '' }));
                  }}
                >
                  <SearchableSelect
                    id={`mixer-product-${index}`}
                    label="Product"
                    options={optionsFor(row)}
                    value={row.product_id}
                    onChange={(id) => {
                      const product = products.find((p) => p.id === id);
                      // A cleared product is really cleared, so it can never be sent and take stock (Sol r4 HIGH 2).
                      update(row.key, (r) => (product ? changeProduct(r, product) : { ...r, product_id: '', product_name: '' }));
                    }}
                    disabled={disabled}
                  />
                </div>}
                <MixerField label="Tank amount" numeric value={row.amount} disabled={disabled}
                  onChange={(amount) => update(row.key, (r) => ({ ...r, amount }))} />
                <MixerField label="Unit" placeholder="gal" value={row.unit} disabled={disabled}
                  onChange={(unit) => update(row.key, (r) => ({ ...r, unit }))} />
                <Dropdown
                  label="Warehouse"
                  value={row.warehouse_id || null}
                  onChange={(id) => update(row.key, (r) => ({ ...r, warehouse_id: id }))}
                  options={warehouseOptions}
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
