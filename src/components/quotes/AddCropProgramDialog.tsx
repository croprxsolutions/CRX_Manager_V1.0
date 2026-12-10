import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatUSD } from '../../lib/money';
import {
  buildQuoteProgramSections, parseQuoteProgramAcres, parseQuotePrograms, previewQuoteProgram,
  quoteProgramPreviewChanged, type QuoteProgramImportResult, type QuoteProgramPreview,
} from '../../lib/quoteProgramImport';
import type { Product, UnitConversion } from '../../types';
import { productPackageText } from '../products/ProductOptionPresentation';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import EmptyState from '../ui/EmptyState';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import Skeleton from '../ui/Skeleton';

type ProgramsRead =
  | { status: 'loading' }
  | { status: 'failed'; retry: () => void }
  | { status: 'loaded'; settingValue: string | null };

interface Props {
  open: boolean;
  /** Use the page's instance ID for a new draft, including when changing between new drafts. */
  quoteId: string;
  /** The page's effective edit permission, including its read-only check. */
  canEdit: boolean;
  customerId: string | null;
  tier: number;
  tierApplied: boolean;
  products: readonly Product[];
  conversions: UnitConversion[];
  productsLoadFailed: boolean;
  referenceDataReady: boolean;
  saving: boolean;
  /** The page owns the app_settings read and Retry. A missing row is represented by null. */
  programsRead: ProgramsRead;
  currentSections: Parameters<typeof buildQuoteProgramSections>[1];
  /** Recheck quote identity/edit rights and return true once the append is accepted. */
  onConfirm: (result: QuoteProgramImportResult) => boolean;
  onClose: () => void;
}

type Parsed = Extract<ReturnType<typeof parseQuotePrograms>, { kind: 'parsed' }>;
type Program = Parsed['programs'][number];
const PRICES_CHANGED = 'Prices or products changed. Check and confirm again.';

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
  if (read.status === 'loading') {
    return <div role="status" className="space-y-2">
      <span className="sr-only">Loading saved programs…</span>
      <Skeleton className="h-4 w-28" />
      <Skeleton className="h-11 w-full" />
    </div>;
  }
  if (read.status === 'failed') {
    return <EmptyState title="Saved programs could not be loaded"
      action={<Button type="button" variant="secondary" className="min-h-11" onClick={read.retry}>Retry</Button>} />;
  }
  if (parsed.kind === 'unreadable') {
    return <p role="alert" className="text-sm text-red-700">
      Saved programs could not be read. Ask an admin to check Crop Programs.
    </p>;
  }
  const options = parsed.programs.map((program) => ({
    value: String(program.position), label: program.name,
    description: [program.crop, program.season].filter(Boolean).join(' · '),
  }));
  return <>
    {options.length ? (
      <Dropdown label="Crop program" value={selected ? String(selected.position) : null}
        placeholder="Choose a program…" options={options} valueLabel={selected?.name} noHelperRow
        onChange={(value) => {
          const program = parsed.programs.find((entry) => String(entry.position) === value);
          if (program) onSelect(program);
        }}
      />
    ) : <EmptyState title="No saved crop programs" />}
    {parsed.skippedProgramRows.length > 0 && (
      <ul aria-label="Skipped programs" className="space-y-1 text-sm text-amber-800">
        {parsed.skippedProgramRows.map((row) => <li key={row}>Program row {row} could not be read</li>)}
      </ul>
    )}
  </>;
}

function ProgramPreview({ preview, version }: { preview: QuoteProgramPreview; version: number }) {
  return <div data-preview-version={version} className="space-y-4">
    {preview.passes.map((pass) => (
      <section key={pass.name} className="min-w-0 rounded-lg border border-gray-200">
        <h3 className="break-words rounded-t-lg bg-cream-dark px-3 py-2 font-semibold text-nav-dark">{pass.name}</h3>
        <ul className="divide-y divide-gray-100">
          {pass.rows.map((row) => 'reason' in row ? (
            <li key={row.number} className="break-words px-3 py-2 text-sm text-amber-800">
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
                  {preview.acres === null ? 'Add acres' : formatUSD(row.line.total_price)}
                </p>
              </div>
              <p className="break-words tabular-nums text-secondary">
                {row.line.actual_rate} {row.line.rate_unit}/acre · {formatUSD(row.line.price_per_unit)}/{row.stockUnit}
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
  </div>;
}

type Review = {
  customerId: string | null;
  program: Program | null;
  acresText: string;
  badAcresInput: boolean;
  preview: QuoteProgramPreview | null;
  version: number;
  pricesChanged: boolean;
};

function useProgramReview(props: Props, programsReady: boolean, priceBlock: string | null) {
  const { customerId } = props;
  const [review, setReview] = useState<Review>({
    customerId, program: null, acresText: '', badAcresInput: false, preview: null, version: 0, pricesChanged: false,
  });
  const acres = parseQuoteProgramAcres(review.acresText, review.badAcresInput);
  const buildPreview = (program: Program, typedAcres: number | null) => {
    if (priceBlock || customerId === null || !programsReady) return null;
    return previewQuoteProgram(program, {
      customerId, acres: typedAcres, tier: props.tier, products: props.products, conversions: props.conversions,
    });
  };

  if (review.customerId !== customerId) {
    setReview({
      ...review, customerId, acresText: '', badAcresInput: false, version: review.version + 1,
      preview: review.program ? buildPreview(review.program, null) : null,
      pricesChanged: review.pricesChanged || review.preview !== null,
    });
  } else if (review.program && !review.preview?.acceptedCount) {
    // A disabled Confirm cannot refresh an all-skipped preview when the inputs recover.
    const fresh = buildPreview(review.program, acres.acres);
    if (fresh && (!review.preview || quoteProgramPreviewChanged(review.preview, fresh))) {
      setReview({ ...review, preview: fresh, version: review.version + 1 });
    }
  }

  const select = (program: Program) => setReview({
    ...review, program, preview: buildPreview(program, acres.acres), version: review.version + 1, pricesChanged: false,
  });
  const changeAcres = (acresText: string, badAcresInput: boolean) => {
    if (!review.program) return;
    const { acres } = parseQuoteProgramAcres(acresText, badAcresInput);
    setReview({
      ...review, acresText, badAcresInput, version: review.version + 1, preview: buildPreview(review.program, acres),
    });
  };
  const refresh = (preview: QuoteProgramPreview) => {
    setReview({ ...review, preview, version: review.version + 1, pricesChanged: true });
  };
  return { review, acres, buildPreview, select, changeAcres, refresh };
}

function ProgramDialogOpening(props: Props) {
  const { programsRead, onClose } = props;
  const acresId = useId();
  const appended = useRef(false);
  const closed = useRef(false);
  const appending = useRef(false);
  const committedVersion = useRef<number | null>(null);
  const settingValue = programsRead.status === 'loaded' ? programsRead.settingValue : null;
  const parsed = useMemo(() => parseQuotePrograms(settingValue), [settingValue]);
  const programsReady = programsRead.status === 'loaded' && parsed.kind === 'parsed' && parsed.programs.length > 0;
  const priceBlock = pricingBlock(props);
  const { review, acres, buildPreview, select, changeAcres, refresh } = useProgramReview(props, programsReady, priceBlock);

  useLayoutEffect(() => {
    committedVersion.current = review.version;
    return () => { committedVersion.current = null; };
  }, [review.version]);

  const close = () => {
    closed.current = true;
    onClose();
  };
  const block = priceBlock ?? (props.saving ? 'Wait for the save to finish' : acres.error);
  const visiblePreview = programsReady && !priceBlock ? review.preview : null;
  const canConfirm = props.canEdit && !block && !!visiblePreview?.acceptedCount;
  const confirm = () => {
    if (!canConfirm || !review.program || !review.preview || committedVersion.current !== review.version
      || closed.current || appending.current || appended.current) return;
    const fresh = buildPreview(review.program, acres.acres);
    if (!fresh) return;
    if (quoteProgramPreviewChanged(review.preview, fresh)) {
      // Invalidate synchronously so any second event for this rendered preview cannot confirm it.
      committedVersion.current = null;
      refresh(fresh);
      return;
    }
    appending.current = true;
    try {
      const sections = buildQuoteProgramSections(fresh, props.currentSections, `crop-program-${crypto.randomUUID()}`);
      if (props.onConfirm({ quoteId: props.quoteId, sections })) {
        appended.current = true;
        close();
      }
    } finally {
      appending.current = false;
    }
  };

  return <Modal open onClose={close} title="Add a crop program" maxWidth="max-w-2xl" footer={
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" className="min-h-11" variant="secondary" onClick={close}>Cancel</Button>
      <Button key={review.version} type="button" className="min-h-11" disabled={!canConfirm}
        onKeyDown={(event) => { if (event.repeat && event.key === 'Enter') event.preventDefault(); }}
        onClick={(event) => { if (event.detail <= 1) confirm(); }}
      >Confirm</Button>
    </div>
  }>
    <div className="space-y-4">
      <ProgramChoices read={programsRead} parsed={parsed} selected={review.program} onSelect={select} />
      {review.program && programsReady && (
        <div className="max-w-xs">
          <Input id={acresId} name="program-acres" label="Acres (optional)" type="number" step="any" min={0}
            value={review.acresText} className="min-h-11 text-base"
            aria-describedby={block && block === acres.error ? `${acresId}-error` : undefined}
            aria-invalid={!!acres.error}
            onChange={(event) => changeAcres(event.currentTarget.value, event.currentTarget.validity.badInput)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (!event.repeat) confirm();
            }}
          />
        </div>
      )}
      {programsReady && block && <p id={`${acresId}-error`} role="status" className="text-sm text-amber-800">{block}</p>}
      {programsReady && review.pricesChanged && <p role="status" className="text-sm font-medium text-amber-800">{PRICES_CHANGED}</p>}
      {visiblePreview && <ProgramPreview preview={visiblePreview} version={review.version} />}
    </div>
  </Modal>;
}

export default function AddCropProgramDialog(props: Props) {
  const { open, canEdit, quoteId, onClose } = props;
  const [opening, setOpening] = useState({ open, quoteId: open && canEdit ? quoteId : null });
  if (opening.open !== open) {
    setOpening({ open, quoteId: open && canEdit ? quoteId : null });
  } else if (opening.quoteId !== null && (!canEdit || quoteId !== opening.quoteId)) {
    setOpening({ open, quoteId: null });
  }
  const valid = open && canEdit && opening.quoteId === quoteId;
  useEffect(() => {
    if (open && !valid) onClose();
  }, [open, valid, onClose]);
  return valid ? <ProgramDialogOpening {...props} /> : null;
}
