import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Download, Plus } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { LoadFailedState } from '../ui/EmptyState';
import PdfPagePreview from '../quotes/PdfPagePreview';
import { useToast } from '../ui/Toast';
import { Sentry } from '../../lib/sentry';
import { downloadOrderSummaryPdf, generateOrderSummaryPdf, type OrderSummaryData } from '../../lib/orderSummaryPdf';
import { downloadPickListPdf, generatePickListPdf, type PickListData } from '../../lib/orderPickListPdf';

type DocKind = 'summary' | 'pick';

const DOCS: { kind: DocKind; label: string; always: string }[] = [
  { kind: 'summary', label: 'Order summary', always: 'Product, Qty, Unit, Unit Price, Extended.' },
  { kind: 'pick', label: 'Pick list', always: 'Product, Unit, Ordered, Delivered, Remaining, Available, Status.' },
];
const FITS = 'Fits Letter and A4; your printer picks the paper. Long names wrap onto a second line.';

interface PrintOrderDialogProps {
  open: boolean;
  onClose: () => void;
  orderNumber: string;
  subtitle: string;
  /** The Settings value (print_manufacturer_on_orders); the chip starts here on every opening. */
  defaultShowManufacturer: boolean;
  /** The PDFs' data, with manufacturers filled in only when asked; read once per opening and chip value. */
  getSummaryData: (withManufacturer: boolean) => Promise<OrderSummaryData>;
  getPickListData: (withManufacturer: boolean) => Promise<PickListData>;
}

/**
 * Print with options (T1.5): pick the document and turn the Manufacturer column on or off for this print only.
 * Settings are never written here. Same shape as the quote's Preview and send.
 */
export default function PrintOrderDialog({ open, onClose, orderNumber, subtitle, ...rest }: PrintOrderDialogProps) {
  const [downloading, setDownloading] = useState(false);
  // Nothing closes the dialog while a download builds, so a PDF never arrives after it was dismissed.
  // PrintOptions unmounts on close, so each opening starts from the Settings value.
  return (
    <Modal open={open} onClose={onClose} closeDisabled={downloading} title={`Print ${orderNumber}`} subtitle={subtitle} size="wide">
      <PrintOptions {...rest} onClose={onClose} downloading={downloading} setDownloading={setDownloading} />
    </Modal>
  );
}

function PrintOptions({ defaultShowManufacturer, getSummaryData, getPickListData, onClose, downloading, setDownloading }:
  Omit<PrintOrderDialogProps, 'open' | 'orderNumber' | 'subtitle'> & { downloading: boolean; setDownloading: (v: boolean) => void }) {
  const { toast } = useToast();
  const ids = useId();
  const hintId = `mfr-help-${ids}`;
  const previewId = `print-preview-${ids}`;
  const [kind, setKind] = useState<DocKind>('summary');
  const [showManufacturer, setShowManufacturer] = useState(defaultShowManufacturer);
  const [showPreview, setShowPreview] = useState(false);
  const [blob, setBlob] = useState<{ pdf: Blob; title: string; seq: number } | null>(null);
  const [preview, setPreview] = useState<'building' | 'ready' | 'failed'>('building');
  // Try again bumps this to rebuild the preview (and reread anything that failed).
  const [attempt, setAttempt] = useState(0);
  const radios = useRef<Record<DocKind, HTMLButtonElement | null>>({ summary: null, pick: null });

  // Each document's data is read once per opening and chip value: a print without the column never waits on
  // (or fails on) the manufacturer lookup; with it on, a failed lookup refuses rather than print blanks.
  // A failed read is dropped from the cache, so the next rebuild or Download reads again.
  const dataRef = useRef<Record<string, Promise<OrderSummaryData | PickListData> | undefined>>({});
  const cached = <T extends OrderSummaryData | PickListData>(key: string, get: () => Promise<T>): Promise<T> => {
    const read = (dataRef.current[key] ??= get()) as Promise<T>;
    read.catch(() => { if (dataRef.current[key] === read) dataRef.current[key] = undefined; });
    return read;
  };
  const summaryData = () => cached(`summary:${showManufacturer}`, () => getSummaryData(showManufacturer));
  const pickData = () => cached(`pick:${showManufacturer}`, () => getPickListData(showManufacturer));

  useEffect(() => {
    let cancelled = false;
    setPreview('building');
    const options = { showManufacturer };
    (async () => {
      try {
        const doc = kind === 'summary'
          ? await generateOrderSummaryPdf(await summaryData(), options)
          : await generatePickListPdf(await pickData(), options);
        if (cancelled) return;
        const pdf = doc.output('blob'); // inside the try: a failed build shows the load-failed state
        setBlob((prev) => ({ pdf, title: kind === 'summary' ? 'Order summary' : 'Pick list', seq: (prev?.seq ?? 0) + 1 }));
        setPreview('ready');
      } catch (err: unknown) {
        if (cancelled) return;
        setPreview('failed');
        Sentry.captureException(err instanceof Error ? err : new Error(String(err)), { extra: { context: 'print_order_preview' } });
      }
    })();
    return () => { cancelled = true; };
    // summaryData/pickData read a per-opening cache; only the document and the chip rebuild.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, showManufacturer, attempt]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const options = { showManufacturer };
      if (kind === 'summary') await downloadOrderSummaryPdf(await summaryData(), options);
      // Stock is read at click time, as the one-click print does: the preview's read may be stale (Sol r1).
      else await downloadPickListPdf(await getPickListData(showManufacturer), options);
      toast('success', kind === 'summary' ? 'Order summary downloaded' : 'Pick list downloaded');
      setDownloading(false);
      onClose();
    } catch (err: unknown) {
      Sentry.captureException(err instanceof Error ? err : new Error(String(err)), { extra: { context: kind === 'summary' ? 'print_order_summary' : 'print_pick_list' } });
      toast('error', kind === 'summary' ? 'Failed to generate PDF' : 'Failed to generate pick list');
      setDownloading(false);
    }
  };

  // Arrow keys move the choice and the focus, as a radiogroup does.
  const onRadioKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const at = DOCS.findIndex((d) => d.kind === kind);
    const next = e.key === 'Home' ? DOCS[0].kind : e.key === 'End' ? DOCS[DOCS.length - 1].kind : DOCS[(at + step + DOCS.length) % DOCS.length].kind;
    setKind(next);
    radios.current[next]?.focus();
  };

  const always = DOCS.find((d) => d.kind === kind)!.always;
  const defaultWord = defaultShowManufacturer ? 'on' : 'off';

  return (
    // Phone: options first, the preview behind "Show preview", actions pinned. md+: preview left, options in a 360px column.
    <div className="-mx-6 -my-5 flex h-[calc(100%+2.5rem)] flex-col md:grid md:grid-cols-[minmax(0,1fr)_360px] md:grid-rows-[minmax(0,1fr)_auto]">
      <div className="min-h-0 flex-1 overflow-y-auto md:contents">
        <div className="flex flex-col gap-5 p-4 md:col-start-2 md:row-start-1 md:overflow-y-auto md:border-l md:border-gray-200 md:px-6 md:py-5">
          <div>
            <span id={`doc-label-${ids}`} className="mb-1 block text-sm font-medium text-secondary">Document</span>
            <div role="radiogroup" aria-labelledby={`doc-label-${ids}`} className="grid grid-cols-2 rounded-lg border border-gray-400 bg-white">
              {DOCS.map((d) => {
                const checked = kind === d.kind;
                return (
                  <button
                    key={d.kind}
                    ref={(el) => { radios.current[d.kind] = el; }}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    tabIndex={checked ? 0 : -1}
                    disabled={downloading}
                    onClick={() => setKind(d.kind)}
                    onKeyDown={onRadioKey}
                    className={`flex min-h-11 items-center justify-center px-2 text-sm first:rounded-l-[7px] last:rounded-r-[7px] [&:not(:first-child)]:border-l [&:not(:first-child)]:border-gray-400 focus-visible:z-[1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nav-dark ${checked ? 'bg-crx-green-light font-semibold text-crx-green shadow-[inset_0_0_0_2px_var(--color-crx-green)]' : 'font-medium text-nav-dark'}`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          <fieldset className="flex min-w-0 flex-col gap-2.5" disabled={downloading}>
            <legend className="mb-2.5 text-sm font-medium text-secondary">Columns on the PDF</legend>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={showManufacturer}
                aria-describedby={hintId}
                onClick={() => setShowManufacturer((v) => !v)}
                className={`inline-flex h-11 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green focus-visible:ring-offset-2 ${showManufacturer ? 'border-crx-green bg-crx-green-light text-crx-green' : 'border-dashed border-gray-400 bg-white text-nav-dark hover:bg-gray-50'}`}
              >
                {showManufacturer ? <Check className="h-4 w-4" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
                Manufacturer<span className="font-normal">{showManufacturer ? ' · printing' : ' · not printing'}</span>
              </button>
            </div>
            <p id={hintId} className="text-sm text-secondary">
              Your Settings default is <strong className="font-semibold text-nav-dark">{defaultWord}</strong>.{' '}
              {showManufacturer === defaultShowManufacturer ? 'Change it here for this print only.' : 'This print only; Settings stay as they are.'}
            </p>
          </fieldset>

          <div className="hidden space-y-1.5 text-sm text-secondary md:block">
            <p>Always printed: {always}</p>
            <p>{FITS}</p>
          </div>
          <details className="text-sm text-secondary md:hidden">
            <summary className="flex min-h-11 cursor-pointer items-center">What always prints {always}</summary>
            <p className="mt-1">{FITS}</p>
          </details>

          <Button
            variant="secondary"
            className="h-11 w-full md:hidden"
            aria-expanded={showPreview}
            aria-controls={previewId}
            onClick={() => setShowPreview((v) => !v)}
            showChevron={false}
          >
            {showPreview ? 'Hide preview' : 'Show preview'}
          </Button>
        </div>

        <div id={previewId} className={`bg-cream-dark p-4 md:col-start-1 md:row-span-2 md:row-start-1 md:block md:overflow-y-auto md:p-7 ${showPreview ? '' : 'max-md:hidden'}`}>
          <div role="status" aria-live="polite" className={preview === 'building' ? 'mb-3 text-sm text-secondary' : 'sr-only'}>
            {preview === 'building' ? 'Building PDF…' : ''}
          </div>
          {preview === 'failed' && <LoadFailedState title="The PDF could not be built" onRetry={() => setAttempt((n) => n + 1)} />}
          {/* The last pages stay mounted but hidden while the new PDF builds; each new PDF gets a fresh preview
              (keyed), which shows its own loading state, so the previous pages are never drawn under the new choice. */}
          {blob && (
            <div aria-hidden={preview !== 'ready'} className={preview === 'ready' ? '' : preview === 'failed' ? 'hidden' : 'invisible'}>
              <PdfPagePreview key={blob.seq} blob={blob.pdf} title={blob.title} />
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col-reverse gap-2.5 border-t border-gray-200 bg-white px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:col-start-2 md:row-start-2 md:flex-row md:justify-end md:border-l md:px-6 md:pb-5">
        <Button variant="secondary" className="h-11 w-full md:w-auto" onClick={onClose} disabled={downloading} showChevron={false}>Cancel</Button>
        <Button
          variant="primary"
          className="h-11 w-full md:w-auto"
          icon={<Download className="h-4 w-4" />}
          onClick={() => void handleDownload()}
          loading={downloading}
          showChevron={false}
        >
          {downloading ? 'Building PDF…' : 'Download PDF'}
        </Button>
      </div>
    </div>
  );
}
