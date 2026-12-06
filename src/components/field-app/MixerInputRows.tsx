import { Plus, Trash2 } from 'lucide-react';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import SearchableSelect from '../ui/SearchableSelect';
import { changeProduct, unplannedInput, type DraftInput } from './mixerLoadDraft';
import type { Choice } from './mixerTabletApi';

interface MixerInputRowsProps {
  rows: DraftInput[];
  onChange: (rows: DraftInput[]) => void;
  products: Choice[];
  warehouses: Choice[];
  jobLabel: (jobId: string | null) => string;
  disabled?: boolean;
}

/** The tank contents: one row per product, with amount, unit and the warehouse it came from. */
export default function MixerInputRows({ rows, onChange, products, warehouses, jobLabel, disabled }: MixerInputRowsProps) {
  const productOptions = products.map((p) => ({ value: p.id, label: p.name }));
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
                    {row.substitute_for ? 'Substitute: the office prices it' : 'Added product: the office reviews it'}
                  </span>
                )}
              </div>
              <div className="grid gap-3 md:grid-cols-[2fr_1fr_1fr_2fr_auto] md:items-end">
                <SearchableSelect
                  id={`mixer-product-${index}`}
                  label="Product"
                  options={productOptions}
                  value={row.product_id}
                  onChange={(id) => {
                    const product = products.find((p) => p.id === id);
                    if (product) update(row.key, (r) => changeProduct(r, product));
                  }}
                  disabled={disabled}
                />
                <label className="block text-sm font-medium text-secondary">
                  Amount in tank
                  <input
                    inputMode="decimal"
                    value={row.amount}
                    onChange={(e) => update(row.key, (r) => ({ ...r, amount: e.target.value }))}
                    disabled={disabled}
                    className="mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-base tabular-nums focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20"
                  />
                </label>
                <label className="block text-sm font-medium text-secondary">
                  Unit
                  <input
                    value={row.unit}
                    onChange={(e) => update(row.key, (r) => ({ ...r, unit: e.target.value }))}
                    disabled={disabled}
                    placeholder="gal"
                    className="mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-base placeholder:text-gray-500 focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20"
                  />
                </label>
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
            </li>
          );
        })}
      </ul>
      <Button variant="secondary" size="lg" icon={<Plus className="h-5 w-5" />} onClick={() => onChange([...rows, unplannedInput(warehouses)])} disabled={disabled}>
        Add a product
      </Button>
    </div>
  );
}
