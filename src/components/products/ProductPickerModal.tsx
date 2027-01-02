import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import Modal from '../ui/Modal';
import Dropdown from '../ui/Dropdown';
import { formatUSD } from '../../lib/money';
import { ProductSearchResultRow } from './ProductSearchResultRow';
import { useProductParents } from '../../lib/productParents';
import { listProductUseTimingOptions } from '../../lib/productUseTimings';
import type { Product, UseTimingOption } from '../../types';

// Rows shown per "Show more" press, and the category toggles.
const PRODUCT_PICKER_PAGE = 50;
const PRODUCT_CATEGORY_FILTERS = ['All', 'Herbicide', 'Fungicide', 'Insecticide', 'Adjuvant', 'Fertilizer', 'Foliar Fertilizer', 'Liquid Fertilizer', 'Seed treatment'] as const;
type ProductCategoryFilter = typeof PRODUCT_CATEGORY_FILTERS[number];
// Fertilizer covers Foliar, Liquid and Dry Water Soluble Fertilizer; the rest match exactly (any case).
const matchesProductCategory = (category: string | null | undefined, filter: ProductCategoryFilter) => {
  if (filter === 'All') return true;
  const c = (category ?? '').trim().toLowerCase();
  return filter === 'Fertilizer' ? c.includes('fertilizer') : c === filter.toLowerCase();
};

const chipClass = (on: boolean) => `inline-flex h-11 items-center rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green focus-visible:ring-offset-2 md:h-10 ${on ? 'border-crx-green bg-crx-green-light text-crx-green' : 'border-gray-300 bg-white text-nav-dark hover:bg-gray-50'}`;

interface ProductPickerModalProps {
  open: boolean;
  onClose: () => void;
  /** The whole active product list (read with fetchAllRows); the picker searches it locally. */
  products: Product[];
  onPick: (product: Product) => void;
  /** Left out when one pick closes the picker (T1.6 Change product): no Keep open box. */
  keepOpen?: boolean;
  onKeepOpenChange?: (keep: boolean) => void;
  showTier2?: boolean;
  /** Right-hand detail per row, e.g. the tier price. */
  trailing?: (product: Product) => ReactNode;
  /** T1.6: passed through to the dialog's footer (New Order's line count, total and Done). */
  footer?: ReactNode;
  /** T1.6: a polite line under the chips, e.g. "X is already on line 3: added again as line 5". */
  status?: string;
  /** T1.6 Change product: its own title, a note above the results, and the row that cannot be picked. */
  title?: ReactNode;
  note?: ReactNode;
  isCurrent?: (product: Product) => boolean;
}

/**
 * The product picker the quote builder and crop programs share: local search, category toggles and the
 * products' use-timing tags (Pre-Emerge Soybean, Post-Emerge Corn...) so a rep can narrow without typing
 * (Mason, 2026-12-15).
 */
export default function ProductPickerModal({
  open, onClose, products, onPick, keepOpen, onKeepOpenChange, showTier2, trailing, footer, status, title, note, isCurrent,
}: ProductPickerModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ProductCategoryFilter>('All');
  const [timing, setTiming] = useState<string | null>(null);
  const [manufacturer, setManufacturer] = useState('');
  const scrollTop = useRef(0);
  const [rowCount, setRowCount] = useState(PRODUCT_PICKER_PAGE);
  const [timingOptions, setTimingOptions] = useState<UseTimingOption[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Arrow keys walk the search box and the result rows; Enter on a row picks it. The filters stay on Tab.
  const moveFocus = (e: KeyboardEvent, from: 'search' | 'list') => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>(':scope > button') ?? []);
    const at = from === 'search' ? -1 : rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : at - 1;
    if (next < 0) { if (from === 'list') { e.preventDefault(); searchRef.current?.focus(); } return; }
    e.preventDefault();
    rows[next]?.focus();
  };
  // A parent's name or nickname finds its sizes (PAR-1).
  const { index: parentIndex } = useProductParents();

  const manufacturers = useMemo(() => {
    const names = new Map<string, string>();
    for (const p of products) {
      const name = p.manufacturer?.trim();
      if (name) names.set(name.toLowerCase(), name);
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }));
  }, [products]);

  // A single pick closes the dialog. Resume where the rep was when adding the next line.
  useLayoutEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = scrollTop.current;
  }, [open]);

  // The timing toggles are a convenience: a failed read leaves them out and the picker still works.
  useEffect(() => {
    if (!open || timingOptions.length > 0) return;
    let live = true;
    listProductUseTimingOptions()
      .then((options) => { if (live) setTimingOptions(options.filter((o) => o.is_active)); })
      .catch(() => {});
    return () => { live = false; };
  }, [open, timingOptions.length]);

  // Only timings some loaded product carries, so a toggle never leads to an empty list.
  const timingChoices = useMemo(() => {
    const used = new Set(products.flatMap((p) => p.use_timings ?? []));
    return timingOptions.filter((o) => used.has(o.code));
  }, [products, timingOptions]);

  const filtered = useMemo(() => {
    const narrowed = products.filter((p) => matchesProductCategory(p.category, category)
      && (!manufacturer || p.manufacturer?.trim().toLowerCase() === manufacturer)
      && (timing === null || (p.use_timings ?? []).includes(timing)));
    if (!query.trim()) return narrowed;
    const q = query.trim().toLowerCase();
    return narrowed.filter(
      (p) =>
        p.product_name.toLowerCase().includes(q) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q)) ||
        p.manufacturer?.toLowerCase().includes(q) ||
        (p.vendor && p.vendor.toLowerCase().includes(q)) ||
        parentIndex.get(p.id)?.name.toLowerCase().includes(q) ||
        parentIndex.get(p.id)?.nickname?.toLowerCase().includes(q)
    );
  }, [parentIndex, products, query, category, timing, manufacturer]);
  useEffect(() => {
    scrollTop.current = 0;
    setRowCount(PRODUCT_PICKER_PAGE);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query, category, timing, manufacturer]);
  const left = Math.max(0, filtered.length - rowCount);
  const timingLabel = timingChoices.find((o) => o.code === timing)?.label;
  const narrowedBy = [category !== 'All' ? category : null, timingLabel, manufacturers.find((m) => m.value === manufacturer)?.label].filter(Boolean).join(' · ');

  return (
    <Modal open={open} onClose={onClose} title={title ?? 'Select'} accent={title ? undefined : 'Product'} maxWidth="max-w-2xl" footer={footer}>
      <div className="space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => moveFocus(e, 'search')}
            aria-label="Search products"
            className="min-h-11 w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
            placeholder="Search by name, SKU, category, or vendor..."
            data-autofocus
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Dropdown
            aria-label="Manufacturer"
            className="min-w-0 flex-1 basis-48"
            noHelperRow
            value={manufacturer || '*'}
            options={[{ value: '*', label: 'All manufacturers' }, ...manufacturers]}
            onChange={(v) => setManufacturer(v === '*' ? '' : v)}
          />
          {onKeepOpenChange && (
            <label className="inline-flex min-h-11 items-center gap-2 text-sm text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={keepOpen}
                onChange={(e) => onKeepOpenChange(e.target.checked)}
                aria-label="Keep open to add several"
                className="rounded border-gray-300 text-crx-green focus:ring-crx-green"
              />
              Keep open<span className="max-md:hidden"> to add several</span>
            </label>
          )}
        </div>
        <div role="group" aria-label="Product category" className="flex flex-wrap gap-2">
          {PRODUCT_CATEGORY_FILTERS.map((filter) => (
            <button key={filter} type="button" aria-pressed={category === filter} onClick={() => setCategory(filter)} className={chipClass(category === filter)}>
              {filter}
            </button>
          ))}
        </div>
        {timingChoices.length > 0 && (
          <div role="group" aria-label="Product timing" className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-secondary">Timing</span>
            <button type="button" aria-pressed={timing === null} onClick={() => setTiming(null)} className={chipClass(timing === null)}>
              Any
            </button>
            {timingChoices.map((option) => (
              <button key={option.code} type="button" aria-pressed={timing === option.code} onClick={() => setTiming(option.code)} className={chipClass(timing === option.code)}>
                {option.label}
              </button>
            ))}
          </div>
        )}
        {note}
        {status && <p role="status" aria-live="polite" className="text-sm text-secondary">{status}</p>}
        <div ref={listRef} onScroll={(e) => { scrollTop.current = e.currentTarget.scrollTop; }} onKeyDown={(e) => moveFocus(e, 'list')} className="max-h-80 overflow-y-auto divide-y divide-gray-50">
          {filtered.length === 0 ? (
            <p className="text-sm text-secondary py-4 text-center">
              {narrowedBy ? `No products found in ${narrowedBy}. Try ${[category !== 'All' ? 'All' : null, timingLabel ? 'Any timing' : null, manufacturer ? 'All manufacturers' : null].filter(Boolean).join(' and ')}.` : 'No products found'}
            </p>
          ) : (
            filtered.slice(0, rowCount).map((p) => (
              <ProductSearchResultRow key={p.id} product={p} onClick={() => onPick(p)} current={isCurrent?.(p)} trailing={(
                <div className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-1 sm:max-w-64 sm:justify-end">
                  <div className="min-w-0 break-words">
                    {p.manufacturer?.trim() && <p className="font-medium text-nav-dark">{p.manufacturer.trim()}</p>}
                    {showTier2 && <p className="tabular-nums">Tier 2 {p.tier2_price == null ? '—' : formatUSD(p.tier2_price)}</p>}
                  </div>
                  {trailing && <div>{trailing(p)}</div>}
                </div>
              )} />
            ))
          )}
          {left > 0 && (
            <button
              type="button"
              onClick={() => {
                setRowCount(rowCount + PRODUCT_PICKER_PAGE);
                // The button leaves once nothing is left; focus then moves to the last row instead of the page.
                if (left <= PRODUCT_PICKER_PAGE) {
                  requestAnimationFrame(() => (listRef.current?.lastElementChild as HTMLElement | null)?.focus());
                }
              }}
              className="min-h-11 w-full px-3 py-2 text-sm font-medium text-crx-green hover:bg-gray-50 hover:underline md:min-h-10"
            >
              Show {PRODUCT_PICKER_PAGE} more ({left} left)
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
