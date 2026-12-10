import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { formatUSD } from '../../lib/money';
import {
  buildQuoteProgramSections, parseQuoteProgramAcres, parseQuotePrograms, previewQuoteProgram,
  quoteProgramPreviewChanged, quoteProgramPreviewRowsChanged, type QuoteProgramImportResult, type QuoteProgramPreview,
} from '../../lib/quoteProgramImport';
import type { Product, UnitConversion } from '../../types';
import { productPackageText } from '../products/ProductOptionPresentation';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import EmptyState, { LoadFailedState } from '../ui/EmptyState';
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
  /** Must be false in the render that changes customers until the new tier is applied
   * (for example, derive it as appliedTierCustomerId === customerId). */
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
  /** Must set open to false. */
  onClose: () => void;
}

type Parsed = Extract<ReturnType<typeof parseQuotePrograms>, { kind: 'parsed' }>;
type Program = Parsed['programs'][number];
const PRICES_CHANGED = 'Prices or products changed. Check and confirm again.';
const CONFIRM_REFUSED = 'This quote can no longer be edited. Close and reopen it.';
const CHECK_PREVIEW = 'Check the preview, then confirm.';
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
    if (hasChoices && choices && document.activeElement === choices) choices.querySelector('button')?.focus();
  }, [hasChoices]);
  useEffect(() => {
    const choices = choicesRef.current;
    if (!choices) return;
    const focusTrigger = () => choices.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.focus();
    choices.addEventListener('focus', focusTrigger, { once: true });
    const disarm = () => choices.removeEventListener('focus', focusTrigger);
    // Queue cleanup after Modal has scheduled its opening focus in the same frame.
    queueMicrotask(() => requestAnimationFrame(disarm));
    return disarm;
  }, []);

  const options = programs.map((program) => ({
    value: String(program.position), label: program.name,
    description: [program.crop, program.season].filter(Boolean).join(' · '),
  }));
  return <div ref={choicesRef} tabIndex={-1} role="group" aria-label="Saved crop programs" data-autofocus>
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
        placeholder="Choose a program…" options={options} valueLabel={selected?.name}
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

type PreviewSnapshot = {
  program: Program;
  inputs: Parameters<typeof previewQuoteProgram>[1];
  preview: QuoteProgramPreview;
};

function previewRowsChanged(before: PreviewSnapshot, after: PreviewSnapshot): boolean {
  // Hold the rep's selection and acreage equal so only changes in pricing inputs affect the notice.
  const previous = before.program === after.program && before.inputs.acres === after.inputs.acres
    ? before.preview
    : previewQuoteProgram(after.program, { ...before.inputs, acres: after.inputs.acres });
  return quoteProgramPreviewRowsChanged(previous, after.preview);
}

type Review = {
  customerId: string | null;
  customerPreviewPending: boolean;
  settingValue: string | null;
  programsReady: boolean;
  program: Program | null;
  acresText: string;
  snapshot: PreviewSnapshot | null;
  version: number;
  requiresReview: boolean;
  message: string | null;
  showReviewHint: boolean;
};

type CommittedVersion = { version: number; shownAt: number };

function reviewAfterInputChange(review: Review, customerId: string | null, programsReady: boolean, fresh: PreviewSnapshot | null): Review {
  const customerChanged = review.customerId !== customerId;
  const readyChanged = review.programsReady !== programsReady;
  const previous = review.snapshot;
  const previewChanged = fresh !== null && (!previous || quoteProgramPreviewChanged(previous.preview, fresh.preview));
  const customerPreviewPending = !fresh && !!review.program && (customerChanged || review.customerPreviewPending);
  const reloaded = readyChanged && programsReady;
  const versionChanged = customerChanged || previewChanged || reloaded;
  if (!versionChanged) {
    if (!readyChanged && customerPreviewPending === review.customerPreviewPending) return review;
    return { ...review, programsReady, customerPreviewPending };
  }
  const priceNotice = fresh && previous?.preview.acceptedCount && previewRowsChanged(previous, fresh) ? PRICES_CHANGED : null;
  return {
    ...review, customerId, customerPreviewPending, programsReady, acresText: customerChanged ? '' : review.acresText,
    snapshot: previewChanged ? fresh : previous, message: customerChanged || previewChanged ? priceNotice : review.message,
    version: review.version + 1, requiresReview: true, showReviewHint: false,
  };
}

function useProgramReview(
  props: Props, settingValue: string | null | undefined, programsReady: boolean, priceBlock: string | null,
  committedVersion: RefObject<CommittedVersion | null>,
) {
  const customerId = props.customerId || null;
  const [review, setReview] = useState<Review>({
    customerId, customerPreviewPending: false, settingValue: settingValue ?? null, programsReady, program: null, acresText: '',
    snapshot: null, version: 0, requiresReview: false, message: null, showReviewHint: false,
  });
  const acres = parseQuoteProgramAcres(review.acresText);
  const buildPreview = (program: Program, typedAcres: number | null): PreviewSnapshot | null => {
    if (priceBlock || customerId === null || !programsReady) return null;
    const inputs = {
      customerId, acres: typedAcres, tier: props.tier, products: props.products, conversions: props.conversions,
    };
    return { program, inputs, preview: previewQuoteProgram(program, inputs) };
  };

  const customerChanged = review.customerId !== customerId;
  if (settingValue !== undefined && review.settingValue !== settingValue) {
    setReview({
      ...review, customerId, customerPreviewPending: false, settingValue, programsReady, program: null, snapshot: null,
      message: null, showReviewHint: false, version: review.version + 1, acresText: customerChanged ? '' : review.acresText,
    });
  } else {
    // Keep the previous snapshot while the new customer's prices are loading, so it can be compared on recovery.
    // A disabled Confirm also cannot refresh an all-skipped preview when the inputs recover.
    const previous = review.snapshot?.preview;
    const awaitingPreview = review.customerPreviewPending || !previous?.acceptedCount || previous.acres !== acres.acres;
    const fresh = review.program && (customerChanged || awaitingPreview)
      ? buildPreview(review.program, customerChanged ? null : acres.acres) : null;
    const nextReview = reviewAfterInputChange(review, customerId, programsReady, fresh);
    if (nextReview !== review) setReview(nextReview);
  }

  const updateFromRep = (program: Program, acresText: string, acres: number | null) => {
    const fresh = buildPreview(program, acres);
    const sameProgram = program === review.program;
    const backgroundChanged = fresh && review.snapshot && previewRowsChanged(review.snapshot, fresh);
    const current = committedVersion.current;
    const carryReview = sameProgram && review.requiresReview
      && (current?.version !== review.version || performance.now() - current.shownAt < CONFIRM_REVIEW_MS);
    setReview({
      ...review, program, acresText, snapshot: fresh ?? (sameProgram ? review.snapshot : null),
      version: review.version + 1, requiresReview: !!backgroundChanged || carryReview,
      message: backgroundChanged ? PRICES_CHANGED : carryReview ? review.message : null, showReviewHint: false,
    });
  };
  const select = (program: Program) => updateFromRep(program, review.acresText, acres.acres);
  const changeAcres = (acresText: string) => {
    if (!review.program) return;
    updateFromRep(review.program, acresText, parseQuoteProgramAcres(acresText).acres);
  };
  const replaceReview = (snapshot: PreviewSnapshot, message: string | null) => setReview({
    ...review, snapshot, message, version: review.version + 1, requiresReview: true, showReviewHint: false,
  });
  const showReviewMessage = () => setReview({ ...review, showReviewHint: true });
  return { review, acres, buildPreview, select, changeAcres, replaceReview, showReviewMessage };
}

function ProgramReviewNotice({ review, block, acresError, confirmRefused }: {
  review: Review; block: string | null; acresError?: string; confirmRefused: boolean;
}) {
  const showReview = review.programsReady && !block && !acresError;
  const notice = review.programsReady ? block ?? (showReview ? review.message : null) : null;
  return <p role="status" className="min-h-12 text-sm font-medium text-amber-800 sm:min-h-10">
    {confirmRefused ? CONFIRM_REFUSED : notice}
    {confirmRefused && notice && <span className="block">{notice}</span>}
    {showReview && review.showReviewHint && <span className="block">{CHECK_PREVIEW}</span>}
  </p>;
}

function ProgramDialogOpening(props: Props & { closed: RefObject<boolean> }) {
  const { programsRead, onClose, closed } = props;
  const acresId = useId();
  const [confirmRefused, setConfirmRefused] = useState(false);
  const appended = useRef(false);
  const appending = useRef(false);
  const committedVersion = useRef<CommittedVersion | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const restoreConfirmFocus = useRef(false);
  const acresRef = useRef<HTMLInputElement>(null);
  const removedAcresHadFocus = useRef(false);
  const attachConfirm = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    if (restoreConfirmFocus.current) {
      restoreConfirmFocus.current = false;
      (button.disabled ? cancelRef.current : button)?.focus();
    }
    // Capture focus before React removes the old button on a version or availability change.
    return () => { restoreConfirmFocus.current = document.activeElement === button; };
  }, []);
  const attachAcres = useCallback((input: HTMLInputElement | null) => {
    acresRef.current = input;
    if (!input) return;
    return () => {
      removedAcresHadFocus.current = document.activeElement === input;
      acresRef.current = null;
    };
  }, []);
  const settingValue = programsRead.status === 'loaded' ? programsRead.settingValue : undefined;
  const parsed = useMemo(() => parseQuotePrograms(settingValue ?? null), [settingValue]);
  const programsReady = programsRead.status === 'loaded' && parsed.kind === 'parsed' && parsed.programs.length > 0;
  const priceBlock = pricingBlock(props);
  const { review, acres, buildPreview, select, changeAcres, replaceReview, showReviewMessage }
    = useProgramReview(props, settingValue, programsReady, priceBlock, committedVersion);
  const block = priceBlock ?? (props.saving ? 'Wait for the save to finish' : null);
  const preview = review.snapshot?.preview;
  const visiblePreview = programsReady && !priceBlock ? preview : null;
  const showAcres = !!review.program && programsReady;
  const acresBlocked = !!block;
  const reviewVisible = visiblePreview != null && !acresBlocked && !acres.error;
  const reviewable = reviewVisible && visiblePreview.acceptedCount > 0;
  const canConfirm = props.canEdit && reviewable && !acres.incomplete;

  useLayoutEffect(() => {
    // An external block can strand focus. Keep it in the input for ordinary typing errors.
    if (removedAcresHadFocus.current || (acresBlocked && acresRef.current === document.activeElement)) {
      removedAcresHadFocus.current = false;
      cancelRef.current?.focus();
    }
  }, [acresBlocked, showAcres]);

  useLayoutEffect(() => {
    if (!reviewable) return;
    committedVersion.current = { version: review.version, shownAt: performance.now() };
    return () => { committedVersion.current = null; };
  }, [reviewable, review.version]);

  const confirm = () => {
    const current = committedVersion.current;
    if (!canConfirm || !review.program || !preview || current?.version !== review.version
      || closed.current || appending.current || appended.current) return;
    if (review.requiresReview && performance.now() - current.shownAt < CONFIRM_REVIEW_MS) {
      showReviewMessage();
      return;
    }
    const fresh = buildPreview(review.program, acres.acres);
    if (!fresh) return;
    if (quoteProgramPreviewChanged(preview, fresh.preview)) {
      // Invalidate synchronously so any second event for this rendered preview cannot confirm it.
      committedVersion.current = null;
      replaceReview(fresh, PRICES_CHANGED);
      return;
    }
    appending.current = true;
    try {
      const sections = buildQuoteProgramSections(fresh.preview, props.currentSections, `crop-program-${++importCount}`);
      if (props.onConfirm({ quoteId: props.quoteId, sections })) {
        appended.current = true;
        onClose();
      } else {
        committedVersion.current = null;
        setConfirmRefused(true);
        replaceReview(fresh, null);
      }
    } finally {
      appending.current = false;
    }
  };

  return <Modal open onClose={onClose} title="Add a crop program" maxWidth="max-w-2xl" footer={
    <div className="flex flex-wrap justify-end gap-2">
      <Button ref={cancelRef} type="button" className="min-h-11" variant="secondary" onClick={onClose}>Cancel</Button>
      <Button ref={attachConfirm} key={`${review.version}-${canConfirm}`} type="button" className="min-h-11" disabled={!canConfirm}
        onKeyDown={(event) => { if (event.repeat && event.key === 'Enter') event.preventDefault(); }}
        onClick={confirm}
      >Confirm</Button>
    </div>
  }>
    <div className="space-y-4">
      <ProgramChoices read={programsRead} parsed={parsed} selected={review.program} onSelect={select} />
      {showAcres && (
        <div className="max-w-xs">
          <label htmlFor={acresId} className="mb-1 block text-sm font-medium text-secondary">Acres (optional)</label>
          {/* The plain input keeps the live error region mounted and mirrors Input.tsx classes. */}
          <input ref={attachAcres} id={acresId} name="program-acres" type="text" inputMode="decimal" value={review.acresText}
            className={`min-h-11 w-full rounded-lg border bg-white px-3 py-2.5 text-base text-nav-dark
              transition-colors duration-150 focus:outline-none focus:ring-2 ${acres.error
                ? 'border-red-500 focus:border-red-500 focus:ring-red-200'
                : 'border-gray-300 focus:border-crx-green focus:ring-crx-green/20'}`}
            aria-describedby={acres.error ? `${acresId}-error` : undefined}
            aria-invalid={!!acres.error}
            onChange={(event) => changeAcres(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (!event.repeat) confirm();
            }}
          />
          <p id={acresId + '-error'} role="status" className="mt-1 min-h-4 text-xs text-red-600">{acres.error}</p>
        </div>
      )}
      <ProgramReviewNotice review={review} block={block} acresError={acres.error} confirmRefused={confirmRefused} />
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
