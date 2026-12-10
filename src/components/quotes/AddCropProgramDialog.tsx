import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { formatUSD } from '../../lib/money';
import {
  buildQuoteProgramSections, parseQuoteProgramAcres, parseQuotePrograms, previewQuoteProgram,
  quoteProgramPreviewChanged, type QuoteProgramImportResult, type QuoteProgramPreview,
} from '../../lib/quoteProgramImport';
import type { Product, UnitConversion } from '../../types';
import { productPackageText } from '../products/ProductOptionPresentation';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import EmptyState, { LoadFailedState } from '../ui/EmptyState';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import Skeleton from '../ui/Skeleton';

type ProgramsRead =
  | { status: 'loading' }
  | { status: 'failed'; retry: () => void }
  | { status: 'loaded'; settingValue: string | null };

interface Props {
  open: boolean;
  /** Saved quote ID, or a page-generated instance ID regenerated on every new-draft load (Phase B). */
  quoteId: string;
  /** The page's effective edit permission, including its read-only check. */
  canEdit: boolean;
  customerId: string | null;
  tier: number;
  /** True only once the page has applied the selected customer's tier to this quote (Phase B). */
  tierApplied: boolean;
  products: readonly Product[];
  conversions: UnitConversion[];
  productsLoadFailed: boolean;
  referenceDataReady: boolean;
  saving: boolean;
  /** The page owns the app_settings read and Retry. A missing row is represented by null. */
  programsRead: ProgramsRead;
  currentSections: Parameters<typeof buildQuoteProgramSections>[1];
  /** Recheck quote identity and refuse while saving, readOnly, or !canEdit. Return true once the append is accepted. */
  onConfirm: (result: QuoteProgramImportResult) => boolean;
  onClose: () => void;
}

type Parsed = Extract<ReturnType<typeof parseQuotePrograms>, { kind: 'parsed' }>;
type Program = Parsed['programs'][number];
const PRICES_CHANGED = 'Prices or products changed. Check and confirm again.';
const CONFIRM_REFUSED = 'This quote can no longer be edited. Close and reopen it.';
const CONFIRM_REVIEW_MS = 400;
const rateFormatter = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 });
let importCount = 0;

function pricingBlock(props: Props): string | null {
  if (!props.customerId) return 'Choose a customer first';
  if (!props.tierApplied) return "Loading this customer's prices";
  if (props.productsLoadFailed) return 'Products could not be loaded. Reload the page.';
  if (!props.referenceDataReady) return 'Products are still loading';
  if (!props.products.some((product) => product.is_active === true)) return 'No active products to add';
  return null;
}

function ProgramChoices({ read, parsed, selected, onSelect }: {
  read: ProgramsRead;
  parsed: ReturnType<typeof parseQuotePrograms>;
  selected: Program | null;
  onSelect: (program: Program) => void;
}) {
  const choicesRef = useRef<HTMLDivElement>(null);
  const programs = parsed.kind === 'parsed' ? parsed.programs : [];
  const hasChoices = read.status === 'loaded' && programs.length > 0;
  useLayoutEffect(() => {
    const choices = choicesRef.current;
    if (hasChoices && choices && document.activeElement === choices) {
      choices.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
  }, [hasChoices]);

  const options = programs.map((program) => ({
    value: String(program.position), label: program.name,
    description: [program.crop, program.season].filter(Boolean).join(' · '),
  }));
  return <div ref={choicesRef} tabIndex={-1} aria-label="Saved crop programs" data-autofocus={!hasChoices || undefined}>
    <p role="status" className="sr-only">{read.status === 'loading' ? 'Loading saved programs…' : ''}</p>
    {read.status === 'loading' ? (
      <div aria-hidden="true" className="space-y-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-11 w-full" />
      </div>
    ) : read.status === 'failed' ? (
      <LoadFailedState title="Saved programs could not be loaded" onRetry={() => {
        choicesRef.current?.focus();
        read.retry();
      }} />
    ) : parsed.kind === 'unreadable' ? (
      <p role="alert" className="text-sm text-red-700">
        Saved programs could not be read. Ask an admin to check Crop Programs.
      </p>
    ) : options.length ? (
      <Dropdown label="Crop program" value={selected ? String(selected.position) : null}
        placeholder="Choose a program…" options={options} valueLabel={selected?.name} modalAutoFocus
        onChange={(value) => {
          const program = programs.find((entry) => String(entry.position) === value);
          if (program) onSelect(program);
        }}
      />
    ) : <EmptyState title="No saved crop programs" />}
    {read.status === 'loaded' && parsed.kind === 'parsed' && parsed.skippedProgramRows.length > 0 && (
      <ul aria-label="Skipped programs" className="space-y-1 text-sm text-amber-800">
        {parsed.skippedProgramRows.map((row) => <li key={row}>Program row {row} could not be read</li>)}
      </ul>
    )}
  </div>;
}

function ProgramPreview({ preview, version }: { preview: QuoteProgramPreview; version: number }) {
  return <div data-preview-version={version} className="space-y-4">
    {preview.passes.map((pass) => (
      <section key={pass.name} className="min-w-0 rounded-lg border border-gray-200">
        <h3 className="break-words rounded-t-lg bg-cream-dark px-3 py-2 font-semibold text-nav-dark">{pass.name}</h3>
        <ul className="divide-y divide-gray-100">
          {pass.rows.map((row) => 'reason' in row ? (
            <li key={row.number} className="break-words border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {row.reason === `Row ${row.number} could not be read` ? row.reason : <>Row {row.number} · {row.reason}</>}
            </li>
          ) : (
            <li key={row.number} className="space-y-1 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div className="min-w-0 break-words">
                  <p className="font-medium text-nav-dark">{row.line.product.product_name}</p>
                  {productPackageText(row.line.product) && <p className="text-secondary">{productPackageText(row.line.product)}</p>}
                </div>
                <p className="font-semibold tabular-nums text-nav-dark">
                  <span className="sr-only">Total: </span>
                  {preview.acres === null ? 'Add acres' : formatUSD(row.line.total_price)}
                </p>
              </div>
              <p className="break-words tabular-nums text-secondary">
                {rateFormatter.format(row.line.actual_rate)} {row.line.rate_unit}/acre · {formatUSD(row.line.price_per_unit)}/{row.stockUnit}
              </p>
              {row.staffNote && (
                <p className="whitespace-pre-wrap break-words text-secondary">
                  {row.staffNote} <span className="text-xs">(staff note, not printed)</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      </section>
    ))}
    {preview.acceptedCount === 0 && (
      <p className="text-sm text-secondary">
        {preview.passes.length === 0 ? 'This program has no products'
          : 'Nothing in this program can be added yet; see the reasons above.'}
      </p>
    )}
  </div>;
}

type Review = {
  customerId: string | null;
  settingValue: string | null;
  program: Program | null;
  acresText: string;
  preview: QuoteProgramPreview | null;
  version: number;
  message: string | null;
};

function useProgramReview(props: Props, settingValue: string | null, programsReady: boolean, priceBlock: string | null) {
  const customerId = props.customerId || null;
  const [review, setReview] = useState<Review>({
    customerId, settingValue, program: null, acresText: '', preview: null, version: 0, message: null,
  });
  const acres = parseQuoteProgramAcres(review.acresText);
  const buildPreview = (program: Program, typedAcres: number | null) => {
    if (priceBlock || customerId === null || !programsReady) return null;
    return previewQuoteProgram(program, {
      customerId, acres: typedAcres, tier: props.tier, products: props.products, conversions: props.conversions,
    });
  };

  if (review.settingValue !== settingValue) {
    setReview({
      ...review, customerId, settingValue, program: null, preview: null, message: null, version: review.version + 1,
      acresText: review.customerId === customerId ? review.acresText : '',
    });
  } else if (review.customerId !== customerId) {
    setReview({
      ...review, customerId, acresText: '', version: review.version + 1,
      preview: review.program ? buildPreview(review.program, null) : null,
      message: review.preview?.acceptedCount ? PRICES_CHANGED : null,
    });
  } else if (review.program && !review.preview?.acceptedCount) {
    // A disabled Confirm cannot refresh an all-skipped preview when the inputs recover.
    const fresh = buildPreview(review.program, acres.acres);
    if (fresh && (!review.preview || quoteProgramPreviewChanged(review.preview, fresh))) {
      setReview({ ...review, preview: fresh, version: review.version + 1 });
    }
  }

  const select = (program: Program) => setReview({
    ...review, program, preview: buildPreview(program, acres.acres), version: review.version + 1, message: null,
  });
  const changeAcres = (acresText: string) => {
    if (!review.program) return;
    const { acres } = parseQuoteProgramAcres(acresText);
    setReview({
      ...review, acresText, version: review.version + 1, preview: buildPreview(review.program, acres), message: null,
    });
  };
  const refresh = (preview: QuoteProgramPreview) => {
    setReview({ ...review, preview, version: review.version + 1, message: PRICES_CHANGED });
  };
  const refuse = () => setReview({ ...review, message: CONFIRM_REFUSED });
  return { review, acres, buildPreview, select, changeAcres, refresh, refuse };
}

function ProgramDialogOpening(props: Props & { closed: RefObject<boolean> }) {
  const { programsRead, onClose, closed } = props;
  const acresId = useId();
  const appended = useRef(false);
  const appending = useRef(false);
  const committedVersion = useRef<{ version: number; shownAt: number } | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const restoreConfirmFocus = useRef(false);
  const settingValue = programsRead.status === 'loaded' ? programsRead.settingValue : null;
  const parsed = useMemo(() => parseQuotePrograms(settingValue), [settingValue]);
  const programsReady = programsRead.status === 'loaded' && parsed.kind === 'parsed' && parsed.programs.length > 0;
  const priceBlock = pricingBlock(props);
  const { review, acres, buildPreview, select, changeAcres, refresh, refuse } = useProgramReview(props, settingValue, programsReady, priceBlock);

  useLayoutEffect(() => {
    committedVersion.current = { version: review.version, shownAt: performance.now() };
    if (restoreConfirmFocus.current) {
      restoreConfirmFocus.current = false;
      (confirmRef.current?.disabled ? cancelRef.current : confirmRef.current)?.focus();
    }
    return () => { committedVersion.current = null; };
  }, [review.version]);

  const block = priceBlock ?? (props.saving ? 'Wait for the save to finish' : null);
  const visiblePreview = programsReady && !priceBlock ? review.preview : null;
  const canConfirm = props.canEdit && !block && !acres.error && !!visiblePreview?.acceptedCount;
  const confirm = () => {
    const current = committedVersion.current;
    if (!canConfirm || !review.program || !review.preview || current?.version !== review.version
      || performance.now() - current.shownAt < CONFIRM_REVIEW_MS
      || closed.current || appending.current || appended.current) return;
    const fresh = buildPreview(review.program, acres.acres);
    if (!fresh) return;
    if (quoteProgramPreviewChanged(review.preview, fresh)) {
      // Invalidate synchronously so any second event for this rendered preview cannot confirm it.
      committedVersion.current = null;
      restoreConfirmFocus.current = document.activeElement === confirmRef.current;
      refresh(fresh);
      return;
    }
    appending.current = true;
    try {
      const sections = buildQuoteProgramSections(fresh, props.currentSections, `crop-program-${++importCount}`);
      if (props.onConfirm({ quoteId: props.quoteId, sections })) {
        appended.current = true;
        onClose();
      } else {
        current.shownAt = performance.now();
        refuse();
      }
    } finally {
      appending.current = false;
    }
  };

  return <Modal open onClose={onClose} title="Add a crop program" maxWidth="max-w-2xl" footer={
    <div className="flex flex-wrap justify-end gap-2">
      <Button ref={cancelRef} type="button" className="min-h-11" variant="secondary" onClick={onClose}>Cancel</Button>
      <Button ref={confirmRef} key={review.version} type="button" className="min-h-11" disabled={!canConfirm}
        onKeyDown={(event) => { if (event.repeat && event.key === 'Enter') event.preventDefault(); }}
        onClick={confirm}
      >Confirm</Button>
    </div>
  }>
    <div className="space-y-4">
      <ProgramChoices read={programsRead} parsed={parsed} selected={review.program} onSelect={select} />
      {review.program && programsReady && (
        <div className="max-w-xs">
          <Input id={acresId} name="program-acres" label="Acres (optional)" type="text" inputMode="decimal"
            value={review.acresText} className="min-h-11 text-base"
            error={acres.error} errorId={`${acresId}-error`}
            aria-describedby={acres.error ? `${acresId}-error` : undefined}
            aria-invalid={!!acres.error}
            onChange={(event) => changeAcres(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (!event.repeat) confirm();
            }}
          />
        </div>
      )}
      <p role="status" className="h-12 text-sm font-medium text-amber-800 sm:h-10">
        {programsReady && (block ?? (!acres.error ? review.message : null))}
      </p>
      {visiblePreview && <ProgramPreview preview={visiblePreview} version={review.version} />}
    </div>
  </Modal>;
}

export default function AddCropProgramDialog(props: Props) {
  const { open, canEdit, quoteId, onClose } = props;
  const closed = useRef(false);
  const [opening, setOpening] = useState({ open, quoteId: open && canEdit ? quoteId : null });
  if (opening.open !== open) {
    setOpening({ open, quoteId: open && canEdit ? quoteId : null });
  } else if (opening.quoteId !== null && (!canEdit || quoteId !== opening.quoteId)) {
    setOpening({ open, quoteId: null });
  }
  const valid = open && canEdit && opening.quoteId === quoteId;
  const close = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  }, [onClose]);
  useLayoutEffect(() => {
    if (!open) closed.current = false;
  }, [open]);
  useEffect(() => {
    if (open && !valid) close();
  }, [open, valid, close]);
  return valid ? <ProgramDialogOpening {...props} closed={closed} onClose={close} /> : null;
}
