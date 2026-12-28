import { useId } from 'react';
import Modal, { ALERT_BUTTON } from '../ui/Modal';
import Button from '../ui/Button';
import { formatCents } from '../../lib/money';
import { hasVisibleText, signedPerUnit } from '../../lib/quotePriceScreens';

/** A line whose price differs from the quote at save time. */
export interface MismatchLine {
  key: string;
  productName: string;
  chargedCents: number;
  quotedCents: number;
  quoteNumber: string;
  unit: string | null;
}

interface Props {
  open: boolean;
  lines: MismatchLine[];
  /** The typed reasons by line key. The page's hook keeps them until a save succeeds, so a failed save keeps them. */
  reasons: Record<string, string>;
  onReasonChange: (key: string, value: string) => void;
  /** Runs the page's own save; the reasons are sent after it succeeds. */
  onSave: () => void;
  /** "Back to the order" and Esc: nothing is saved. */
  onBack: () => void;
  /** The main button, as the page's own save button reads ("Save changes" on order edit). */
  saveLabel?: string;
}

function blankLine(names: string[]): string {
  if (names.length === 0) return '';
  return `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} blank: shows as \u201cNo reason given\u201d on the report.`;
}

/**
 * T1.4 save prompt (board MisSave): one optional reason per mismatched line. It never blocks: Save always runs the
 * page's save. A bottom sheet on phones, as the app's other alert sheets.
 */
export default function PriceMismatchReasonDialog({ open, lines, reasons, onReasonChange, onSave, onBack, saveLabel = 'Save order' }: Props) {
  const baseId = useId();
  const noteId = `${baseId}-blank`;
  const reasonOf = (key: string) => reasons[key] ?? '';
  const blanks = lines.filter((l) => !hasVisibleText(reasonOf(l.key)));
  const firstBlankKey = blanks[0]?.key;
  const n = lines.length;

  return (
    <Modal
      open={open}
      onClose={onBack}
      size="alert"
      compactAlert
      maxWidth="md:max-w-[560px]"
      title={`${n} ${n === 1 ? 'price differs' : 'prices differ'} from the quote`}
      footer={<>
        <Button variant="secondary" className={ALERT_BUTTON} onClick={onBack}>Back to the order</Button>
        <Button className={ALERT_BUTTON} onClick={onSave}>{saveLabel}</Button>
      </>}
    >
      <p>The order saves either way. A short reason helps the office see why; it shows on the Price mismatches report.</p>
      {/* Only the lines scroll: the title above and the blank-reasons line below stay in view. */}
      <ul className="mt-1 max-h-[40dvh] overflow-y-auto overscroll-contain">
        {lines.map((l, i) => {
          const fieldId = `${baseId}-r${i}`;
          return (
            <li key={l.key} className="grid gap-1.5 border-t border-cream-dark py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="font-semibold text-nav-dark [overflow-wrap:anywhere]">{l.productName}</span>
                <span className="text-[13px] text-amber-800 tabular-nums">
                  {formatCents(l.chargedCents)} vs quoted {formatCents(l.quotedCents)} on {l.quoteNumber} ({signedPerUnit(l.chargedCents - l.quotedCents, l.unit)})
                </span>
              </div>
              <label htmlFor={fieldId} className="text-[13px] font-medium text-nav-dark">
                Why this price? <span className="font-normal text-secondary">(one line, optional)</span>
              </label>
              <input
                id={fieldId}
                type="text"
                maxLength={500}
                aria-label={`Reason for ${l.productName} price`}
                aria-describedby={noteId}
                data-autofocus={l.key === firstBlankKey ? true : undefined}
                value={reasonOf(l.key)}
                placeholder="For example: matched a competitor"
                onChange={(e) => onReasonChange(l.key, e.target.value)}
                className="min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-nav-dark placeholder:text-gray-500 focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20 md:text-sm"
              />
            </li>
          );
        })}
      </ul>
      <p id={noteId} aria-live="polite" className={blanks.length > 0 ? 'border-t border-cream-dark pt-2 text-[13px]' : 'text-[13px]'}>{blankLine(blanks.map((l) => l.productName))}</p>
    </Modal>
  );
}
